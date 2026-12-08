// Two-household isolation for /api/wishlist (#102) on D1. An unauthenticated
// call on every handler is a 401 and leaves every table unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as wishlist from "../route";
import * as item from "../[id]/route";
import { PATCH as setStatus } from "../[id]/status/route";

const FAM = "wishd1-family";
const FAM2 = "wishd1-family-2";
const PARENT = "wishd1-parent";
const OTHER = "wishd1-other";
const WISH = "wishd1-wish";

describe("wishlist — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { wishlist: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { wishlist: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("WishlistItem", [
      { id: WISH, family_id: FAM, requested_by: PARENT, title: "Home bike" },
      { id: "wishd1-wish-2", family_id: FAM2, requested_by: OTHER, title: "FOREIGN bike" },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/wishlist/${WISH}`;
    const statuses = [
      (await wishlist.GET(routeRequest("/api/wishlist"))).status,
      (await item.GET(routeRequest(path), params({ id: WISH }))).status,
      (await wishlist.POST(routeRequest("/api/wishlist", { body: { title: "x" } }))).status,
      (await item.PATCH(routeRequest(path, { method: "PATCH", body: { title: "x" } }), params({ id: WISH }))).status,
      (await item.DELETE(routeRequest(path, { method: "DELETE" }), params({ id: WISH }))).status,
      (await setStatus(routeRequest(`${path}/status`, { method: "PATCH", body: { status: "received" } }), params({ id: WISH }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's wishlist", async () => {
    const res = await wishlist.GET(routeRequest("/api/wishlist", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home bike");
    expect(text).not.toContain("FOREIGN");
  });
});
