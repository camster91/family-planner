// Two-household isolation for /api/sick-days and /api/sick-days/[id] (#102)
// on D1: unauthenticated callers get 401, and (owner decision 2026-11-19) a
// child cannot start a sick day for anyone, in or out of their household.
// Every refusal leaves every table unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";

// These routes read the session through next/headers (getServerActor).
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
import { GET, POST } from "../route";
import * as sickDay from "../[id]/route";

const FAM = "sickd1-family";
const FAM2 = "sickd1-family-2";
const PARENT = "sickd1-parent";
const TEEN = "sickd1-teen";
const CHILD = "sickd1-child";
const OTHER = "sickd1-other";
const OTHER_CHILD = "sickd1-other-child";
const SICK = "sickd1-sick";
const T0 = new Date("2026-09-02T00:00:00Z");

describe("sick days — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    mockSessionAs = null;
    d1.seed.household({
      id: FAM, features: { "sick-days": true },
      members: [{ id: PARENT, role: "parent" }, { id: TEEN, role: "teen" }, { id: CHILD, role: "child" }],
    });
    d1.seed.household({ id: FAM2, features: { "sick-days": true }, members: [{ id: OTHER, role: "parent" }, { id: OTHER_CHILD, role: "child" }] });
    d1.insert("SickDay", [
      { id: SICK, family_id: FAM, person_id: CHILD, started_at: T0, symptoms: "Home cough", severity: "mild", temperature_log: [], created_by: PARENT },
      { id: "sickd1-sick-teen", family_id: FAM, person_id: TEEN, started_at: T0, symptoms: "Teen headache", severity: "mild", temperature_log: [], created_by: PARENT },
      { id: "sickd1-sick-2", family_id: FAM2, person_id: OTHER_CHILD, started_at: T0, symptoms: "FOREIGN cough", severity: "mild", temperature_log: [], created_by: OTHER },
    ]);
    d1.insert("Medication", {
      id: "sickd1-med-teen", family_id: FAM, sick_day_id: "sickd1-sick-teen", person_id: TEEN, name: "Teen inhaler",
      dosage: "2 puffs", schedule: "as needed", created_by: PARENT,
    });
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/sick-days/${SICK}`;
    expect((await GET(routeRequest("/api/sick-days"))).status).toBe(401);
    expect((await POST(routeRequest("/api/sick-days", { body: { person_id: CHILD, severity: "mild" } }))).status).toBe(401);
    expect((await sickDay.PATCH(routeRequest(path, { method: "PATCH", body: { notes: "x" } }), params({ id: SICK }))).status).toBe(401);
    expect((await sickDay.DELETE(routeRequest(path, { method: "DELETE" }), params({ id: SICK }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it.each<[string, string, string]>([
    ["a child", CHILD, CHILD],
    ["a child", CHILD, TEEN],
    ["another household's child", OTHER_CHILD, CHILD],
  ])("owner decision 2026-11-19: %s (%s) cannot start a sick day (for %s), and nothing is written", async (_label, who, person) => {
    mockSessionAs = who;
    const before = snapshotRows(d1);
    const res = await POST(routeRequest("/api/sick-days", { as: who, body: { person_id: person, severity: "mild" } }));
    expect(res.status).toBe(403);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a parent can start one for their own child (the 403s above are the role rule)", async () => {
    mockSessionAs = PARENT;
    const res = await POST(routeRequest("/api/sick-days", { as: PARENT, body: { person_id: CHILD, severity: "mild" } }));
    expect(res.status).toBeLessThan(300);
    expect(d1.count("SickDay", "family_id = ? AND person_id = ?", FAM, CHILD)).toBe(2);
    expect(d1.count("SickDay", "family_id = ?", FAM2)).toBe(1);
  });
});
