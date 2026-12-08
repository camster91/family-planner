// /api/recipes and /api/recipes/[id] (ADR-0007, #251) on D1: two households,
// roles (O-7) and the `meals` feature gate. An unauthenticated call on every
// handler is a 401 and leaves every table unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as recipes from "../route";
import * as recipe from "../[id]/route";

const FAM = "recd1-family";
const FAM2 = "recd1-family-2";
const PARENT = "recd1-parent";
const OTHER = "recd1-other";
const RECIPE = "recd1-recipe";

describe("recipes — two households, roles and gate on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { meals: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { meals: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Recipe", [
      { id: RECIPE, family_id: FAM, title: "Home lasagne", created_by: PARENT },
      { id: "recd1-recipe-2", family_id: FAM2, title: "FOREIGN lasagne", created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/recipes/${RECIPE}`;
    const P = params({ id: RECIPE });
    const statuses = [
      (await recipes.GET(routeRequest("/api/recipes"))).status,
      (await recipes.POST(routeRequest("/api/recipes", { body: { title: "x" } }))).status,
      (await recipe.GET(routeRequest(path), P)).status,
      (await recipe.PATCH(routeRequest(path, { method: "PATCH", body: { title: "x" } }), P)).status,
      (await recipe.DELETE(routeRequest(path, { method: "DELETE" }), P)).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's recipes", async () => {
    const res = await recipes.GET(routeRequest("/api/recipes", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home lasagne");
    expect(text).not.toContain("FOREIGN");
  });
});
