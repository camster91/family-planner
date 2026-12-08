// Two-household + parent-only isolation for /api/allowance (#102).
// PATCH /api/allowance/[id] has its own test next to that route.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as allowance from "../route";
import { db, req, writesTo, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("allowance — two households; parents manage, kids read their own", () => {
  beforeEach(() => db.reset());

  it("returns 401 without a session", async () => {
    req({ as: null });
    expect((await allowance.GET(req({ as: null }))).status).toBe(401);
    expect((await allowance.POST(req({ body: { to_user_id: "child-a", amount: 5 } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});
