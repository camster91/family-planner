// Account and household deletion routes (D-3, docs/product/ACCOUNT_DELETION.md)
// on D1: DELETE /api/users (own account), DELETE /api/family (whole
// household) and GET /api/users/deletion. Unauthenticated calls, the per-member
// rate limit (a real D1 RateLimitEntry counter) and a malformed
// Idempotency-Key are all refused before anything is deleted, and the other
// household is never touched.
import bcrypt from "bcryptjs";
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";

jest.mock("@/lib/calendar-sync/sync", () => ({
  ...jest.requireActual("@/lib/calendar-sync/sync"),
  revokeProviderGrant: jest.fn(async () => false),
}));

import { DELETE as deleteAccount } from "../route";
import { GET as deletionOptions } from "../deletion/route";
import { DELETE as deleteFamily } from "@/app/api/family/route";

const PW = "correct horse 42";
const KEY = "5f0c2b3e-8a41-4c1d-9e0f-1a2b3c4d5e6f";
const FAM = "deld1-family";
const FAM2 = "deld1-family-2";
const PARENT = "deld1-parent";
const TEEN = "deld1-teen";
const OTHER = "deld1-other";

function account(as: string | null, body: unknown, headers: Record<string, string> = {}) {
  return deleteAccount(routeRequest("/api/users", { as, method: "DELETE", body, headers }));
}
function household(as: string | null, body: unknown) {
  return deleteFamily(routeRequest("/api/family", { as, method: "DELETE", body }));
}

beforeAll(() => {
  for (const level of ["log", "warn", "error", "info"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
});

// The Worker verifies passwords through the private PASSWORD_COMPUTE service
// binding (src/lib/cloudflare/local-password-compute.ts). Stand in for that
// service with an in-process bcrypt compare speaking the same JSON contract.
const passwordCompute = {
  fetch: async (request: Request) => {
    const body = (await request.json()) as { operation: string; secret: string; encodedHash?: string };
    if (body.operation !== "compare-password") return new Response("unsupported", { status: 400 });
    return Response.json({ ok: await bcrypt.compare(body.secret, body.encodedHash ?? "") });
  },
};

describe("account and household deletion on D1", () => {
  const d1 = useD1({ env: { PASSWORD_COMPUTE: passwordCompute } });

  beforeEach(() => {
    // Low bcrypt cost keeps the suite fast; production uses cost 12.
    const password = bcrypt.hashSync(PW, 4);
    d1.seed.household({
      id: FAM, name: "Household A",
      members: [{ id: PARENT, role: "parent", password }, { id: TEEN, role: "teen", password }],
    });
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: "parent", password }] });
  });

  describe("DELETE /api/users (own account)", () => {
    it("401 without a session; nothing written", async () => {
      const before = snapshotRows(d1);
      expect((await account(null, { password: PW, confirmation: "DELETE" })).status).toBe(401);
      expect(snapshotRows(d1)).toEqual(before);
    });

    it("is rate limited per member", async () => {
      // Five attempts already used in the current window for this member.
      d1.insert("RateLimitEntry", {
        id: "deld1-limit", key: `account-delete:${TEEN}`, count: 5, windowStart: Date.now(), resetAt: Date.now() + 60_000,
      });
      const res = await account(TEEN, { password: PW, confirmation: "delete" });
      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("60");
      expect(d1.get('SELECT count FROM "RateLimitEntry" WHERE key = ?', `account-delete:${TEEN}`)).toEqual({ count: 6 });
      expect(d1.count("User", "id = ?", TEEN)).toBe(1);
      // Another member's counter is separate.
      expect(d1.count("RateLimitEntry", "key = ?", `account-delete:${PARENT}`)).toBe(0);
    });

    it("an invalid Idempotency-Key is a 400 before anything runs", async () => {
      const before = snapshotRows(d1);
      const res = await account(TEEN, { password: PW, confirmation: "DELETE" }, { "Idempotency-Key": "short" });
      expect(res.status).toBe(400);
      expect(snapshotRows(d1)).toEqual(before);
    });

    it("a valid request deletes only the caller (the refusals above guard a real delete)", async () => {
      const res = await account(TEEN, { password: PW, confirmation: "DELETE" }, { "Idempotency-Key": KEY });
      expect(res.status).toBe(200);
      expect(d1.count("User", "id = ?", TEEN)).toBe(0);
      expect(d1.count("User", "id IN (?, ?)", PARENT, OTHER)).toBe(2);
      expect(d1.count("Family", "id IN (?, ?)", FAM, FAM2)).toBe(2);
    });
  });

  describe("DELETE /api/family (whole household)", () => {
    it("401 without a session; nothing written", async () => {
      const before = snapshotRows(d1);
      expect((await household(null, { familyId: FAM, password: PW, confirmation: "household a" })).status).toBe(401);
      expect(snapshotRows(d1)).toEqual(before);
    });
  });

  describe("GET /api/users/deletion", () => {
    it("401 without a session", async () => {
      const before = snapshotRows(d1);
      expect((await deletionOptions(routeRequest("/api/users/deletion"))).status).toBe(401);
      expect(snapshotRows(d1)).toEqual(before);
    });
  });
});
