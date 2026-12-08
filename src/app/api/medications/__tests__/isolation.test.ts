// Two-household isolation for GET /api/medications and /api/medications/[id]
// (#102). POST is covered by route.test.ts.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import { GET } from "../route";
import * as medication from "../[id]/route";
import { db, req, params, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("medications — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    req({ as: null });
    expect((await GET(req({ as: null }))).status).toBe(401);
    expect((await medication.PATCH(req({ body: { markDoseTaken: true } }), params({ id: "med-a" }))).status).toBe(401);
    expect((await medication.DELETE(req(), params({ id: "med-a" }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
  describe("D1: teen/child see and dose only their own medications", () => {
    beforeEach(() => {
      db.rows("medication").push({
        id: "med-a-teen", family_id: "family-A", sick_day_id: null, person_id: "teen-a",
        name: "Teen inhaler", dosage: "2 puffs", schedule: "as needed", next_dose_at: null,
        last_dose_at: null, active: true, notes: null, created_by: "parent-a", created_at: new Date("2026-09-02T00:00:00Z"),
      });
    });
  });
});
