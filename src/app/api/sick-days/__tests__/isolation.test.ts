// Two-household isolation for GET /api/sick-days and /api/sick-days/[id]
// (#102). POST is covered by route.test.ts.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import { GET, POST } from "../route";
import * as sickDay from "../[id]/route";
import { db, req, params, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("sick days — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    req({ as: null });
    expect((await GET(req({ as: null }))).status).toBe(401);
    expect((await sickDay.PATCH(req({ body: { notes: "x" } }), params({ id: "sick-a" }))).status).toBe(401);
    expect((await sickDay.DELETE(req(), params({ id: "sick-a" }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
  describe("D1: teen/child see only their own sick days", () => {
    beforeEach(() => {
      db.rows("sickDay").push({
        id: "sick-a-teen", family_id: "family-A", person_id: "teen-a", started_at: new Date("2026-09-02T00:00:00Z"),
        ended_at: null, symptoms: "Teen headache", severity: "mild", status: "active", temperature_log: [],
        notes: null, created_by: "parent-a", created_at: new Date("2026-09-02T00:00:00Z"),
      });
      db.rows("medication").push({
        id: "med-a-teen", family_id: "family-A", sick_day_id: "sick-a-teen", person_id: "teen-a",
        name: "Teen inhaler", dosage: "2 puffs", schedule: "as needed", next_dose_at: null,
        last_dose_at: null, active: true, notes: null, created_by: "parent-a", created_at: new Date("2026-09-02T00:00:00Z"),
      });
    });
    it.each<[UserKey, string]>([
      ["childA", "child-a"],
      ["childA", "teen-a"],
      ["childB", "child-a"],
    ])("owner decision 2026-11-19: %s cannot start a sick day (for %s), and nothing is written", async (who, person) => {
      expect((await POST(req({ as: who, body: { person_id: person, severity: "mild" } }))).status).toBe(403);
      expect(db.writes).toHaveLength(0);
    });
  });
});
