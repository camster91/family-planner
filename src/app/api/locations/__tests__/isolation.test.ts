// Two-household + parent-only isolation for /api/locations (#102). Saved
// places carry precise addresses, which are parent-only.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({
  featureGate: async (familyId: string) => {
    const helper = require("@/__tests__/helpers/two-household");
    const family = helper.db.find("family", familyId);
    return family?.features?.locations === false
      ? helper.nextServerMock.NextResponse.json(
          { error: "This feature is turned off for your family" },
          { status: 403 },
        )
      : null;
  },
}));

import * as locations from "../route";
import * as location from "../[id]/route";
import { db, FAMILY_A, FAMILY_B, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("locations — two households, parent only", () => {
  beforeEach(() => {
    db.reset();
    // The route-level gate reads the fake household flag, while the
    // transaction still re-checks it after the membership locks.
    db.find("family", FAMILY_A)!.features = { locations: true };
    db.find("family", FAMILY_B)!.features = { locations: true };
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await locations.GET(req({ as: null }))).status).toBe(401);
    expect((await locations.POST(req({ body: { label: "Gym" } }))).status).toBe(401);
    expect((await location.PATCH(req({ body: { label: "Gym" } }), params({ id: "loc-a" }))).status).toBe(401);
    expect((await location.DELETE(req(), params({ id: "loc-a" }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});
