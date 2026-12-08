// /api/users — own account only, on D1. Without a session every handler is
// a 401 and the database is unchanged.
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as users from "../route";

const FAM = "usrd1-family";
const FAM2 = "usrd1-family-2";
const PARENT = "usrd1-parent";
const OTHER = "usrd1-other";

describe("/api/users — own account only, on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: "parent", name: "Home Parent" }] });
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: "parent", name: "FOREIGN Parent" }] });
  });

  it("returns 401 without a session, writing nothing", async () => {
    const before = snapshotRows(d1);
    expect((await users.GET(routeRequest("/api/users"))).status).toBe(401);
    expect((await users.PATCH(routeRequest("/api/users", { method: "PATCH", body: { name: "x" } }))).status).toBe(401);
    expect((await users.DELETE(routeRequest("/api/users", { method: "DELETE" }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in member reads their own account and no one else's", async () => {
    const res = await users.GET(routeRequest("/api/users", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home Parent");
    expect(text).not.toContain("FOREIGN");
  });
});
