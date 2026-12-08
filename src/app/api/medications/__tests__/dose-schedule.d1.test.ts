// Logging a dose must never invent the next dose time (#102 follow-up), on D1.
//
// PATCH /api/medications/[id] used to set next_dose_at = now + 12 h on every
// "Mark dose taken", whatever the free-text schedule said ("Every 4-6 hours",
// "Once daily"). A wrong "Next dose" time on a child's medicine is a safety
// problem, so a logged dose now clears next_dose_at unless the parent gives
// the next time (`next_dose_at`) or the interval (`interval_hours`, 1..48).
// Malformed bodies are refused with 400 and leave every table unchanged,
// including the leftover next-dose time.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";

// The route reads the session through next/headers (getServerActor).
let mockSessionAs: string | null = null;
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "session_token" && mockSessionAs
        ? { value: require("@/__tests__/helpers/d1-harness").sessionToken(mockSessionAs) }
        : undefined,
  }),
  headers: async () => new Headers(),
}));

import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { PATCH } from "../[id]/route";

const HOUR = 60 * 60 * 1000;
const FAM = "dosed1-family";
const PARENT = "dosed1-parent";
const CHILD = "dosed1-child";
const MED = "dosed1-med";

describe("PATCH /api/medications/[id] — dose log on D1", () => {
  const d1 = useD1();
  let nextDose = 0;

  beforeEach(() => {
    mockSessionAs = PARENT;
    d1.seed.household({ id: FAM, features: { "sick-days": true }, members: [{ id: PARENT, role: "parent" }, { id: CHILD, role: "child" }] });
    // A next-dose time left over from an earlier dose.
    nextDose = Date.now() + 2 * HOUR;
    d1.insert("Medication", {
      id: MED, family_id: FAM, person_id: CHILD, name: "Syrup", dosage: "5ml", schedule: "Every 4-6 hours",
      next_dose_at: nextDose, created_by: PARENT,
    });
  });

  it("the leftover next dose is really stored (the refusals below have something to protect)", () => {
    expect(d1.get('SELECT next_dose_at FROM "Medication" WHERE id = ?', MED)).toEqual({ next_dose_at: nextDose });
  });

  it.each([
    [{ markDoseTaken: true, interval_hours: 0 }],
    [{ markDoseTaken: true, interval_hours: 49 }],
    [{ markDoseTaken: true, interval_hours: "6" }],
    [{ markDoseTaken: true, next_dose_at: "not a date" }],
    [{ markDoseTaken: true, interval_hours: 6, next_dose_at: new Date().toISOString() }],
    [{ interval_hours: 6 }],
    [{ markDoseTaken: "yes" }],
    [{ name: 42 }],
    [{ notes: ["x"] }],
    [null],
    ["text"],
  ])("refuses %p with 400 { error } and writes nothing", async (body) => {
    const before = snapshotRows(d1);
    const res = await PATCH(
      routeRequest(`/api/medications/${MED}`, { as: PARENT, method: "PATCH", body: typeof body === "string" ? JSON.stringify(body) : body }),
      params({ id: MED }),
    );
    expect(res.status).toBe(400);
    expect(typeof (await res.json()).error).toBe("string");
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a plain logged dose clears the leftover next dose instead of inventing one", async () => {
    const res = await PATCH(routeRequest(`/api/medications/${MED}`, { as: PARENT, method: "PATCH", body: { markDoseTaken: true } }), params({ id: MED }));
    expect(res.status).toBe(200);
    const row = d1.get<{ next_dose_at: number | null; last_dose_at: number | null; family_id: string }>(
      'SELECT next_dose_at, last_dose_at, family_id FROM "Medication" WHERE id = ?', MED)!;
    expect(row.next_dose_at).toBeNull();
    expect(row.last_dose_at).toEqual(expect.any(Number));
    expect(row.family_id).toBe(FAM);
  });

  it("interval_hours sets the next dose from the logged time", async () => {
    const res = await PATCH(routeRequest(`/api/medications/${MED}`, { as: PARENT, method: "PATCH", body: { markDoseTaken: true, interval_hours: 6 } }), params({ id: MED }));
    expect(res.status).toBe(200);
    const row = d1.get<{ next_dose_at: number; last_dose_at: number }>('SELECT next_dose_at, last_dose_at FROM "Medication" WHERE id = ?', MED)!;
    expect(row.next_dose_at - row.last_dose_at).toBe(6 * HOUR);
  });
});
