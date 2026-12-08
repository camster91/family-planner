// Two-household isolation for /api/anniversaries and /api/anniversaries/[id] (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import { GET, POST } from "../route";
import { PATCH, DELETE } from "../[id]/route";
import { db, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";
import { hashDeviceToken } from "@/lib/device-session";

const newDate = { name: "Gran", type: "birthday", date: "2026-12-01" };

describe("anniversaries — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await POST(req({ body: newDate }))).status).toBe(401);
    expect((await PATCH(req({ body: { name: "x" } }), params({ id: "ann-a" }))).status).toBe(401);
    expect((await DELETE(req(), params({ id: "ann-a" }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
  // Legacy rows (created_by NULL, created before the column existed) cannot
  // prove ownership, so they stay parent-edit-only (docs/ROLE_AND_ISOLATION_MATRIX.md).
});
