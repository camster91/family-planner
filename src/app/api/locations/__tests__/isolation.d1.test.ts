// Two-household isolation for /api/locations (#102) on D1, parent only. The
// locations feature is on for both households through the real gate (the
// write transaction re-checks it), so a 401 here is the session check.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as locations from "../route";
import * as location from "../[id]/route";

const FAM = "locd1-family";
const FAM2 = "locd1-family-2";
const PARENT = "locd1-parent";
const OTHER = "locd1-other";
const LOC = "locd1-loc";

describe("locations — two households on D1, parent only", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { locations: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { locations: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("FamilyLocation", [
      { id: LOC, family_id: FAM, user_id: PARENT, label: "Home", address: "1 Home Street", is_primary: true },
      { id: "locd1-loc-2", family_id: FAM2, user_id: OTHER, label: "Home", address: "1 FOREIGN Street", is_primary: true },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/locations/${LOC}`;
    expect((await locations.GET(routeRequest("/api/locations"))).status).toBe(401);
    expect((await locations.POST(routeRequest("/api/locations", { body: { label: "Gym" } }))).status).toBe(401);
    expect((await location.PATCH(routeRequest(path, { method: "PATCH", body: { label: "Gym" } }), params({ id: LOC }))).status).toBe(401);
    expect((await location.DELETE(routeRequest(path, { method: "DELETE" }), params({ id: LOC }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's places", async () => {
    const res = await locations.GET(routeRequest("/api/locations", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("1 Home Street");
    expect(text).not.toContain("FOREIGN");
  });
});
