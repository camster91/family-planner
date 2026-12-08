// Two-household + role isolation for /api/handoff, /api/handoff/[id] and
// /api/handoff/[id]/regenerate-token (#102). The public share view has its own
// test under share/[token].

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as handoffs from "../route";
import * as handoff from "../[id]/route";
import { POST as regenerate } from "../[id]/regenerate-token/route";
import { db, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("handoff — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const statuses = [
      (await handoffs.GET(req())).status,
      (await handoffs.POST(req({ body: { sitter_name: "Sam" } }))).status,
      (await handoff.PATCH(req({ body: { sitter_name: "x" } }), params({ id: "handoff-a" }))).status,
      (await handoff.DELETE(req(), params({ id: "handoff-a" }))).status,
      (await regenerate(req(), params({ id: "handoff-a" }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(db.writes).toHaveLength(0);
  });
});
