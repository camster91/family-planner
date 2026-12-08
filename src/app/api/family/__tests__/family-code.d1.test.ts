/**
 * Short family codes on D1 (ported from the PostgreSQL
 * family-code.integration.test.ts, retire-postgres step 3).
 *
 * A new 12-character code typed as shown (XXXX-XXXX-XXXX) and an old
 * 24-character code both join through POST /api/family/join; the real D1
 * join limiter refuses past its limit; a collision on Family.invite_code
 * during "Get a new family code" is retried with a fresh code (the D1 route
 * recognizes SQLite's UNIQUE message instead of Prisma's P2002).
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";

jest.mock("@/lib/family-invite", () => {
  const actual = jest.requireActual("@/lib/family-invite");
  return { ...actual, createFamilyInviteCode: jest.fn(actual.createFamilyInviteCode) };
});

import * as codes from "@/lib/family-invite";
import { POST as JOIN } from "../join/route";
import { GET as LOOKUP } from "../lookup/route";
import { POST as ROTATE } from "../invite-code/route";

const NEW_FAM = "fcode-family-new";
const OLD_FAM = "fcode-family-old";
const OLD_CODE = "usm7ghmbcypks2c29m9mdeha"; // a 24-character O-34 code
const PARENT = "fcode-parent";
const JOINERS = ["fcode-joiner-a", "fcode-joiner-b", "fcode-joiner-c"];

describe("family codes on D1", () => {
  const d1 = useD1();
  let newCode = "";
  let ip = "";
  let ipCounter = 10;

  const request = (as: string, body?: unknown, query?: Record<string, string>) =>
    routeRequest("/api/family/join", { as, body, query, headers: { "x-forwarded-for": ip } });
  const familyOf = (id: string) => d1.get<{ family_id: string | null }>('SELECT family_id FROM "User" WHERE id = ?', id)?.family_id ?? null;
  const inviteCode = (id: string) => d1.get<{ invite_code: string }>('SELECT invite_code FROM "Family" WHERE id = ?', id)!.invite_code;

  beforeAll(() => {
    for (const level of ["log", "info", "warn", "error"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
  });

  beforeEach(() => {
    ip = `203.0.113.${ipCounter++}`;
    newCode = jest.requireActual("@/lib/family-invite").createFamilyInviteCode();
    d1.seed.household({ id: NEW_FAM, name: "New code home", invite_code: newCode, members: [{ id: PARENT, role: "parent" }] });
    d1.insert("Family", { id: OLD_FAM, name: "Old code home", invite_code: OLD_CODE, features: {} });
    for (const id of JOINERS) d1.seed.user({ id, role: "child", family_id: null });
  });

  it("joins with a new code typed as shown (XXXX-XXXX-XXXX)", async () => {
    const shown = codes.formatFamilyCode(newCode);
    expect(shown).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const found = await json(await LOOKUP(request(JOINERS[0], undefined, { code: shown })));
    expect(found.status).toBe(200);
    expect(found.body.family).toEqual({ id: NEW_FAM, name: "New code home" });
    const res = await JOIN(request(JOINERS[0], { inviteCode: shown }));
    expect(res.status).toBe(200);
    expect(familyOf(JOINERS[0])).toBe(NEW_FAM);
    expect(d1.count("AuditLog", "family_id = ? AND action = 'member.joined' AND target_id = ?", NEW_FAM, JOINERS[0])).toBe(1);
  });

  it("joins with an old 24-character code, as stored and grouped; the stored code is unchanged", async () => {
    expect((await JOIN(request(JOINERS[1], { inviteCode: OLD_CODE }))).status).toBe(200);
    const grouped = await JOIN(request(JOINERS[2], { inviteCode: codes.formatFamilyCode(OLD_CODE).toUpperCase() }));
    expect(grouped.status).toBe(200);
    expect(d1.count("User", "id LIKE 'fcode-joiner-%' AND family_id = ?", OLD_FAM)).toBe(2);
    expect(inviteCode(OLD_FAM)).toBe(OLD_CODE);
  });

  it("the real limiter refuses an account after 10 join attempts an hour, across IPs", async () => {
    for (let i = 0; i < 10; i++) {
      ip = `203.0.113.${200 + i}`;
      expect((await JOIN(request(JOINERS[0], { inviteCode: "zzzzzzzzzzzz" }))).status).toBe(404);
    }
    ip = "203.0.113.250";
    const res = await JOIN(request(JOINERS[0], { inviteCode: newCode }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(familyOf(JOINERS[0])).toBeNull();
  });

  it("a duplicate invite_code is refused by the UNIQUE index and the rotate route retries with a fresh code", async () => {
    // The unique index itself (D1 wording of Prisma's P2002).
    expect(() => d1.run('UPDATE "Family" SET invite_code = ? WHERE id = ?', newCode, OLD_FAM)).toThrow(/UNIQUE constraint failed: Family\.invite_code/);
    expect(inviteCode(OLD_FAM)).toBe(OLD_CODE);

    // The route's retry loop: first candidate collides with OLD_FAM's code.
    const fresh = jest.requireActual("@/lib/family-invite").createFamilyInviteCode();
    const create = codes.createFamilyInviteCode as jest.Mock;
    create.mockReturnValueOnce(OLD_CODE).mockReturnValueOnce(fresh);
    const res = await json(await ROTATE(routeRequest("/api/family/invite-code", { as: PARENT, method: "POST" })));
    expect(res.status).toBe(200);
    expect(res.body.inviteCode).toBe(fresh);
    expect(inviteCode(NEW_FAM)).toBe(fresh);
    expect(inviteCode(OLD_FAM)).toBe(OLD_CODE);
    // The failed attempt's batch rolled back: one audit row, for the winner.
    expect(d1.count("AuditLog", "family_id = ? AND action = 'invite_code.rotated'", NEW_FAM)).toBe(1);
  });
});
