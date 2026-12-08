// Two-household isolation for /api/pickups and /api/pickups/[id] (#102) on
// D1. An unauthenticated call is a 401 and leaves every table unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { GET } from "../route";
import * as pickup from "../[id]/route";

const FAM = "pkd1-family";
const FAM2 = "pkd1-family-2";
const PARENT = "pkd1-parent";
const OTHER = "pkd1-other";
const PICKUP = "pkd1-pickup";

describe("pickups — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { pickups: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { pickups: true }, members: [{ id: OTHER, role: "parent" }] });
    const soon = new Date(Date.now() + 6 * 60 * 60 * 1000);
    d1.insert("Pickup", [
      { id: PICKUP, family_id: FAM, title: "Home school pickup", pickup_time: soon, assigned_to: PARENT, created_by: PARENT },
      { id: "pkd1-pickup-2", family_id: FAM2, title: "FOREIGN school pickup", pickup_time: soon, assigned_to: OTHER, created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/pickups/${PICKUP}`;
    expect((await GET(routeRequest("/api/pickups"))).status).toBe(401);
    expect((await pickup.PATCH(routeRequest(path, { method: "PATCH", body: { completed: true } }), params({ id: PICKUP }))).status).toBe(401);
    expect((await pickup.DELETE(routeRequest(path, { method: "DELETE" }), params({ id: PICKUP }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's pickups", async () => {
    const res = await GET(routeRequest("/api/pickups", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home school pickup");
    expect(text).not.toContain("FOREIGN");
  });
});
