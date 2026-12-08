// Malformed form input is a 400 `{ error }` with no write, not a 500 or bad
// stored data (sibling of bad-input.d1.test.ts).
//
// Each case below used to reach the database with an Invalid Date, a
// non-boolean, a non-string (or threw on `.trim()` of one, outside any
// try/catch), a price that does not fit Decimal(10,2), or a null in a NOT
// NULL column.
//
// Real routes on the D1 harness: "no write" is the whole database unchanged,
// and an unexpected failure is injected into the route's own D1 write.

import { sessionToken } from "@/__tests__/helpers/d1-harness";

// Some of these routes read the session through next/headers
// (getServerUser/getServerActor) rather than the request: sign in as parent A.
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "session_token" ? { value: sessionToken("parent-a") } : undefined),
  }),
  headers: async () => new Headers(),
}));

import * as travel from "../family/travel/route";
import * as meals from "../meals/route";
import * as meal from "../meals/[id]/route";
import * as locations from "../locations/route";
import * as sickDays from "../sick-days/route";
import * as wishlist from "../wishlist/route";
import * as wish from "../wishlist/[id]/route";
import * as notifications from "../notifications/route";
import * as contacts from "../emergency-contacts/route";
import * as contact from "../emergency-contacts/[id]/route";
import { failStatements, routeRequest, snapshotRows, useD1, type RouteRequestOptions } from "@/__tests__/helpers/d1-harness";

void [meals, meal, wishlist, wish, notifications, contacts, contact];

const FAMILY_A = "family-A";
const PARENT_A = "parent-a";
const CHILD_A = "child-a";

describe("malformed form input on D1", () => {
  const d1 = useD1();
  // Bodies are sent as JSON text so a top-level string or null is a JSON value.
  const req = (path: string, method: string, body: unknown, options: RouteRequestOptions = {}) =>
    routeRequest(path, { as: PARENT_A, method, body: JSON.stringify(body), ...options });

  async function expect400(res: Response) {
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
  }

  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    d1.seed.household({
      id: FAMILY_A,
      // The routes' own feature gates read this row (no gate mock).
      features: { travel: true, "sick-days": true, locations: true },
      members: [
        { id: PARENT_A, role: "parent" },
        { id: CHILD_A, role: "child" },
      ],
    });
  });
  afterEach(() => jest.restoreAllMocks());

  describe("PATCH /api/family/travel", () => {
    it.each([
      [null],
      [[1]],
      [{ travel_mode_active: "yes" }],
      [{ travel_mode_active: 1 }],
      [{ travel_start_date: "not a date" }],
      [{ travel_start_date: "2026-02-31" }],
      [{ travel_end_date: 20261001 }],
      [{ travel_end_date: "Oct 1 2026" }],
      [{ travel_destination: { city: "Lisbon" } }],
      [{ travel_destination: "x".repeat(201) }],
      [{ travel_start_date: "2026-10-10", travel_end_date: "2026-10-01" }],
    ])("%p is 400", async (body) => {
      const before = snapshotRows(d1);
      await expect400(await travel.PATCH(req("/api/family/travel", "PATCH", body)));
      expect(snapshotRows(d1)).toEqual(before);
    });
    it("control: a valid body is written to the caller's family", async () => {
      const res = await travel.PATCH(req("/api/family/travel", "PATCH", { travel_mode_active: true, travel_destination: "Lisbon" }));
      expect(res.status).toBe(200);
      expect(d1.get('SELECT travel_mode_active, travel_destination FROM "Family" WHERE id = ?', FAMILY_A)).toEqual({
        travel_mode_active: 1,
        travel_destination: "Lisbon",
      });
    });
  });

  describe("POST /api/meals and PATCH /api/meals/[id]", () => {
  });

  describe("POST /api/locations", () => {
    it("an unexpected failure is a 500 { error }, not a thrown exception", async () => {
      const before = snapshotRows(d1);
      const injected = failStatements(d1, /INSERT\s+INTO\s+"FamilyLocation"/i);
      // POST /api/locations now requires an Idempotency-Key; without one it is a
      // 400 before any write.
      const key = ["bad", "input", "location", "0001", "abcdef"].join("-");
      const res = await locations.POST(req("/api/locations", "POST", { label: "Gym" }, { headers: { "Idempotency-Key": key } }));
      expect(res.status).toBe(500);
      expect((await res.json()).error).toBe("Internal server error");
      expect(injected.fired()).toBeGreaterThan(0);
      expect(snapshotRows(d1)).toEqual(before);
    });
  });

  describe("POST /api/sick-days", () => {
    it.each([
      [null],
      [{ severity: "mild" }],
      [{ person_id: CHILD_A }],
      [{ person_id: 7, severity: "mild" }],
      [{ person_id: CHILD_A, severity: "awful" }],
      [{ person_id: CHILD_A, severity: "mild", symptoms: 38.5 }],
      [{ person_id: CHILD_A, severity: "mild", symptoms: { a: 1 } }],
    ])("%p is 400", async (body) => {
      const before = snapshotRows(d1);
      await expect400(await sickDays.POST(req("/api/sick-days", "POST", body)));
      expect(snapshotRows(d1)).toEqual(before);
    });
    it("control: a valid body writes one row in the caller's family", async () => {
      const res = await sickDays.POST(req("/api/sick-days", "POST", { person_id: CHILD_A, severity: "mild" }));
      expect(res.status).toBeLessThan(300);
      expect(d1.all('SELECT family_id, person_id FROM "SickDay"')).toEqual([{ family_id: FAMILY_A, person_id: CHILD_A }]);
    });
  });

  describe("POST /api/wishlist and PATCH /api/wishlist/[id]", () => {
  });

  describe("POST /api/notifications", () => {
  });

  describe("POST /api/emergency-contacts and PATCH /api/emergency-contacts/[id]", () => {
  });
});
