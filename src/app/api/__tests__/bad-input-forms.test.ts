// Malformed form input is a 400 `{ error }` with no write, not a 500 or bad
// stored data (sibling of bad-input.test.ts).
//
// Each case below used to reach Prisma with an Invalid Date, a non-boolean, a
// non-string (or threw on `.trim()` of one, outside any try/catch), a price
// that does not fit Decimal(10,2), or a null in a NOT NULL column.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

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
import { db, FAMILY_A, req, params, bodyOf, writesTo, fakePrisma } from "@/__tests__/helpers/two-household";

async function expect400(res: any) {
  expect(res.status).toBe(400);
  const body = await bodyOf(res);
  expect(typeof body.error).toBe("string");
  expect(body.error.length).toBeGreaterThan(0);
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d);

beforeEach(() => db.reset());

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
    await expect400(await travel.PATCH(req({ as: "parentA", method: "PATCH", body })));
    expect(writesTo("family")).toHaveLength(0);
  });
});

describe("POST /api/meals and PATCH /api/meals/[id]", () => {
  const valid = { date: "2026-10-05", meal_type: "dinner" };
});

describe("POST /api/locations", () => {
  beforeEach(() => {
    // The locked writer rechecks the live family feature after taking the
    // membership locks, so this validation fixture must represent an enabled
    // Locations family rather than relying on the route-level gate mock.
    db.find("family", FAMILY_A)!.features = { locations: true };
  });
  it("an unexpected failure is a 500 { error }, not a thrown exception", async () => {
    const spy = jest.spyOn(fakePrisma.familyLocation, "create").mockRejectedValueOnce(new Error("db down"));
    const res = await locations.POST(req({ as: "parentA", method: "POST", body: { label: "Gym" } }));
    expect(res.status).toBe(500);
    expect((await bodyOf(res)).error).toBe("Internal server error");
    spy.mockRestore();
  });
});

describe("POST /api/sick-days", () => {
  it.each([
    [null],
    [{ severity: "mild" }],
    [{ person_id: "child-a" }],
    [{ person_id: 7, severity: "mild" }],
    [{ person_id: "child-a", severity: "awful" }],
    [{ person_id: "child-a", severity: "mild", symptoms: 38.5 }],
    [{ person_id: "child-a", severity: "mild", symptoms: { a: 1 } }],
  ])("%p is 400", async (body) => {
    await expect400(await sickDays.POST(req({ as: "parentA", method: "POST", body })));
    expect(writesTo("sickDay")).toHaveLength(0);
  });
});

describe("POST /api/wishlist and PATCH /api/wishlist/[id]", () => {
});

describe("POST /api/notifications", () => {
  const note = { userId: "child-a", title: "Hi", message: "Dinner", type: "system" };
});

describe("POST /api/emergency-contacts and PATCH /api/emergency-contacts/[id]", () => {
});
