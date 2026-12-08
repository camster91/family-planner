// Two-household isolation for /api/wishlist, /[id] and /[id]/status (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as wishlist from "../route";
import * as item from "../[id]/route";
import { PATCH as setStatus } from "../[id]/status/route";
import { db, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("wishlist — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const statuses = [
      (await wishlist.GET(req())).status,
      (await item.GET(req(), params({ id: "wish-a" }))).status,
      (await wishlist.POST(req({ body: { title: "x" } }))).status,
      (await item.PATCH(req({ body: { title: "x" } }), params({ id: "wish-a" }))).status,
      (await item.DELETE(req(), params({ id: "wish-a" }))).status,
      (await setStatus(req({ body: { status: "received" } }), params({ id: "wish-a" }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(db.writes).toHaveLength(0);
  });
});
