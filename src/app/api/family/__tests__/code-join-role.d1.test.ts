/**
 * Family-code join role (Codex/Astra review 2026-12-20, blocker #1).
 *
 * A family code used to join everyone except a teen as a child, so a second
 * parent who joined the obvious way silently lost every parent power. The
 * person now says who is joining (`joinAs`) on the join page:
 * - 'parent' joins as a parent, the same trust as an emailed parent invite
 *   (the code is shared in person by a parent);
 * - 'child' keeps a teen a teen and joins everyone else as a child;
 * - no choice (an older client) keeps that same child/teen default.
 * An emailed invite's role is set by the parent who sent it; `joinAs` never
 * changes it, up or down.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashInviteToken } from "@/lib/family-invite";
import { POST as JOIN } from "../join/route";
import { POST as CREATE_CHORE } from "@/app/api/chores/create/route";

jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);

const FAM = "cjr-family";
const OTHER = "cjr-other-family";
const CODE = "cjrcode7k2m";
const PARENT = "cjr-parent";
const KID_IN_FAMILY = "cjr-kid";
const TODAY = new Date().toISOString().slice(0, 10);

describe("family-code join role", () => {
  const d1 = useD1();
  let ipCounter = 10;
  let ip = "";

  const join = (as: string, body: Record<string, unknown>) =>
    JOIN(routeRequest("/api/family/join", { as, body, headers: { "x-forwarded-for": ip } }));
  const member = (id: string) =>
    d1.get<{ role: string; family_id: string | null }>('SELECT role, family_id FROM "User" WHERE id = ?', id);
  const auditSummary = (id: string) =>
    d1.get<{ summary: string }>(
      `SELECT summary FROM "AuditLog" WHERE action = 'member.joined' AND target_id = ?`, id,
    )?.summary;
  const createChore = (as: string) =>
    CREATE_CHORE(routeRequest("/api/chores/create", {
      as, body: { title: `Chore by ${as}`, assigned_to: KID_IN_FAMILY, due_date: TODAY, points: 5 },
    }));

  beforeAll(() => {
    for (const level of ["log", "info", "warn", "error"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
  });

  beforeEach(() => {
    ip = `198.51.100.${ipCounter++}`;
    d1.seed.household({
      id: FAM, name: "Code home", invite_code: CODE,
      members: [{ id: PARENT, role: "parent" }, { id: KID_IN_FAMILY, role: "child" }],
    });
    d1.seed.household({ id: OTHER, name: "Other home", members: [{ id: "cjr-other-parent", role: "parent" }] });
  });

  it("an existing parent-role account that joins by code as a parent keeps the parent role", async () => {
    // e.g. a parent who left an earlier household: the role is still 'parent'.
    d1.seed.user({ id: "cjr-spouse", role: "parent", family_id: null });
    const res = await join("cjr-spouse", { inviteCode: CODE, joinAs: "parent" });
    expect(res.status).toBe(200);
    expect(member("cjr-spouse")).toEqual({ role: "parent", family_id: FAM });
    expect(auditSummary("cjr-spouse")).toMatch(/parent/);
  });

  it("a new adult who picks parent joins as a parent and passes the parent check to create a chore", async () => {
    // A fresh sign-up is stored as 'parent' with no family (createD1Registration).
    d1.seed.user({ id: "cjr-new-adult", role: "parent", family_id: null, email_verified: 1 });
    expect((await createChore("cjr-new-adult")).status).not.toBe(200);
    const res = await join("cjr-new-adult", { inviteCode: CODE, joinAs: "parent" });
    expect(res.status).toBe(200);
    expect(member("cjr-new-adult")).toEqual({ role: "parent", family_id: FAM });
    const created = await json(await createChore("cjr-new-adult"));
    expect(created.status).toBe(200);
    expect(d1.count("Chore", "family_id = ? AND title = ?", FAM, "Chore by cjr-new-adult")).toBe(1);
    // Joined the code's household only.
    expect(d1.count("User", "id = ? AND family_id = ?", "cjr-new-adult", OTHER)).toBe(0);
  });

  it("a kid who picks child or teen joins as a child and cannot create chores", async () => {
    // A kid's own fresh sign-up is also stored as 'parent' until it joins.
    d1.seed.user({ id: "cjr-new-kid", role: "parent", family_id: null });
    const res = await join("cjr-new-kid", { inviteCode: CODE, joinAs: "child" });
    expect(res.status).toBe(200);
    expect(member("cjr-new-kid")).toEqual({ role: "child", family_id: FAM });
    expect((await createChore("cjr-new-kid")).status).toBe(403);
  });

  it("a request with no choice (an older client) keeps the child default", async () => {
    d1.seed.user({ id: "cjr-legacy", role: "parent", family_id: null });
    expect((await join("cjr-legacy", { inviteCode: CODE })).status).toBe(200);
    expect(member("cjr-legacy")).toEqual({ role: "child", family_id: FAM });
  });

  it("a teen stays a teen when joining as a child or teen, or with no choice", async () => {
    d1.seed.user({ id: "cjr-teen-a", role: "teen", family_id: null });
    d1.seed.user({ id: "cjr-teen-b", role: "teen", family_id: null });
    expect((await join("cjr-teen-a", { inviteCode: CODE, joinAs: "child" })).status).toBe(200);
    expect((await join("cjr-teen-b", { inviteCode: CODE })).status).toBe(200);
    expect(member("cjr-teen-a")).toEqual({ role: "teen", family_id: FAM });
    expect(member("cjr-teen-b")).toEqual({ role: "teen", family_id: FAM });
  });

  it("refuses an unknown joinAs value without joining", async () => {
    d1.seed.user({ id: "cjr-bad", role: "parent", family_id: null });
    expect((await join("cjr-bad", { inviteCode: CODE, joinAs: "admin" })).status).toBe(400);
    expect(member("cjr-bad")).toEqual({ role: "parent", family_id: null });
  });

  describe("emailed invites are unchanged; joinAs never moves their role", () => {
    const TOKEN_PARENT = "d".repeat(64);
    const TOKEN_CHILD = "e".repeat(64);
    beforeEach(() => {
      const expires_at = new Date(Date.now() + 86_400_000);
      d1.insert("FamilyInvite", {
        id: "cjr-invite-parent", family_id: FAM, email: "cjr-invited-parent@example.test", role: "parent",
        token_hash: hashInviteToken(TOKEN_PARENT), expires_at, created_by: PARENT,
      });
      d1.insert("FamilyInvite", {
        id: "cjr-invite-child", family_id: FAM, email: "cjr-invited-kid@example.test", role: "child",
        token_hash: hashInviteToken(TOKEN_CHILD), expires_at, created_by: PARENT,
      });
      d1.seed.user({ id: "cjr-invited-parent", role: "parent", family_id: null });
      d1.seed.user({ id: "cjr-invited-kid", role: "parent", family_id: null });
    });

    it("a parent invite joins as a parent (even if a client sends joinAs child) and can create chores", async () => {
      expect((await join("cjr-invited-parent", { token: TOKEN_PARENT, joinAs: "child" })).status).toBe(200);
      expect(member("cjr-invited-parent")).toEqual({ role: "parent", family_id: FAM });
      expect((await createChore("cjr-invited-parent")).status).toBe(200);
      expect(d1.get('SELECT accepted_at FROM "FamilyInvite" WHERE id = ?', "cjr-invite-parent")).not.toEqual({ accepted_at: null });
    });

    it("a child invite stays a child even if a client sends joinAs parent", async () => {
      expect((await join("cjr-invited-kid", { token: TOKEN_CHILD, joinAs: "parent" })).status).toBe(200);
      expect(member("cjr-invited-kid")).toEqual({ role: "child", family_id: FAM });
    });
  });
});
