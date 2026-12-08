/**
 * Joins cannot orphan an account into a household being deleted, on D1
 * (ported from the PostgreSQL join-vs-deletion.integration.test.ts,
 * retire-postgres step 3).
 *
 * Postgres serialised a join against a deletion with an advisory lock. D1 has
 * no locks: the join (by code or email invite) and invited registration are
 * single atomic batches whose UPDATE/INSERT re-checks that the household (and
 * invite) still exist. Here the household is deleted in the gap between the
 * route's pre-check reads and its write batch (the window the Postgres lock
 * covered); each request then fails cleanly (404 / 400) and no account is
 * left behind pointing at the deleted household. A real deleteD1Household
 * racing a join always ends in one of the two consistent outcomes.
 *
 * Dropped from the Postgres suite: "deleteHousehold takes the same lock" (no
 * advisory locks on D1; batch atomicity replaces them).
 */
import crypto from "node:crypto";

// The Worker hashes passwords through a password-compute service binding,
// which Jest does not have; the hash value is irrelevant to this suite.
jest.mock("@/lib/auth", () => ({ ...jest.requireActual("@/lib/auth"), hashPassword: async () => "$2b$12$fixture" }));
import { routeRequest, setCloudflareTestEnv, useD1, type HarnessStatement } from "@/__tests__/helpers/d1-harness";
import type { D1Store } from "@/lib/cloudflare/database";
import { deleteD1Household } from "@/lib/cloudflare/account-deletion";
import { POST as JOIN } from "../join/route";
import { POST as REGISTER } from "@/app/api/auth/register/route";

const FAM = "jvd-family";
const PARENT = "jvd-parent";
const JOINER = "jvd-joiner";
const CODE = "jvdinvitecode0001";
const NEW_EMAIL = "jvd-newcomer@example.test";

describe("joins vs household deletion on D1", () => {
  const d1 = useD1();
  /** Runs once, right before the next write batch reaches the database. */
  let beforeNextBatch: (() => void) | null = null;

  const request = (body: unknown, as?: string) =>
    routeRequest("/api/family/join", {
      as,
      body,
      headers: { "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}` },
    });

  function deleteHouseholdNow() {
    // What a committed household deletion leaves behind (as the Postgres
    // suite's second connection did): invites, members and the family gone.
    d1.run('DELETE FROM "FamilyInvite" WHERE family_id = ?', FAM);
    d1.run('DELETE FROM "User" WHERE family_id = ?', FAM);
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM);
  }

  function invite(email: string): string {
    const token = crypto.randomBytes(32).toString("hex");
    d1.insert("FamilyInvite", {
      id: `jvd-invite-${email}`,
      family_id: FAM,
      email,
      role: "child",
      token_hash: crypto.createHash("sha256").update(token).digest("hex"),
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
      created_by: PARENT,
    });
    return token;
  }

  function seed() {
    d1.seed.household({ id: FAM, name: "Join Race", invite_code: CODE, members: [{ id: PARENT, role: "parent", name: "P" }] });
    d1.seed.user({ id: JOINER, role: "teen", name: "J", family_id: null });
  }

  beforeAll(() => {
    for (const level of ["log", "info", "warn"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
  });

  beforeEach(() => {
    // Interpose on env.DB so a test can run the deletion between the route's
    // reads and its write batch.
    beforeNextBatch = null;
    const real = d1.db;
    const intercept = (session: D1Store): D1Store =>
      ({
        ...session,
        prepare: (q: string) => session.prepare(q),
        batch: async (statements: HarnessStatement[]) => {
          const hook = beforeNextBatch;
          beforeNextBatch = null;
          hook?.();
          return (session as unknown as { batch: (s: HarnessStatement[]) => Promise<unknown> }).batch(statements);
        },
      }) as unknown as D1Store;
    const wrapped = { ...intercept(real), withSession: () => intercept(real.withSession("first-primary") as unknown as D1Store) } as unknown as D1Store;
    setCloudflareTestEnv({ DB: wrapped });
    seed();
  });

  it("a join by invite code that loses to the deletion gets 404; the joiner is not orphaned", async () => {
    beforeNextBatch = deleteHouseholdNow;
    const res = await JOIN(request({ inviteCode: CODE }, JOINER));
    expect(res.status).toBe(404);
    expect(d1.get('SELECT family_id, role FROM "User" WHERE id = ?', JOINER)).toEqual({ family_id: null, role: "teen" });
    expect(d1.count("AuditLog", "action = 'member.joined'")).toBe(0);
  });

  it("a join by email invite that loses to the deletion gets 404", async () => {
    const token = invite(`${JOINER}@example.test`);
    beforeNextBatch = deleteHouseholdNow;
    const res = await JOIN(request({ token }, JOINER));
    expect(res.status).toBe(404);
    expect(d1.get('SELECT family_id FROM "User" WHERE id = ?', JOINER)).toEqual({ family_id: null });
  });

  it("registration with an invite that loses to the deletion gets 400 and creates no account", async () => {
    const token = invite(NEW_EMAIL);
    beforeNextBatch = deleteHouseholdNow;
    const res = await REGISTER(
      routeRequest("/api/auth/register", {
        body: { email: NEW_EMAIL, password: "Correct-Horse-42!", name: "Newcomer", inviteToken: token },
        headers: { "x-forwarded-for": "198.51.100.250" },
      }),
    );
    expect(res.status).toBe(400);
    expect(d1.count("User", "email = ?", NEW_EMAIL)).toBe(0);
  });

  it("a real deletion racing a join never leaves an orphaned account", async () => {
    for (let round = 0; round < 5; round++) {
      if (round > 0) {
        d1.run('DELETE FROM "User" WHERE id IN (?, ?)', PARENT, JOINER);
        d1.run('DELETE FROM "Family" WHERE id = ?', FAM);
        seed();
      }
      const [joined, deleted] = await Promise.all([
        JOIN(request({ inviteCode: CODE }, JOINER)),
        deleteD1Household(FAM, PARENT, { database: d1.db, revokeCalendarGrant: async () => undefined, removeObject: async () => undefined }),
      ]);
      expect(deleted).toMatchObject({ deleted: true });
      expect(d1.count("Family", "id = ?", FAM)).toBe(0);
      const joiner = d1.get<{ family_id: string | null }>('SELECT family_id FROM "User" WHERE id = ?', JOINER);
      if (joined.status === 200) {
        // Joined first: deleted with the household.
        expect(joiner).toBeUndefined();
      } else {
        // Lost: refused, and still an account of its own.
        expect(joined.status).toBe(404);
        expect(joiner).toEqual({ family_id: null });
      }
    }
  });
});
