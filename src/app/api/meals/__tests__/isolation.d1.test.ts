// Two-household isolation for /api/meals and /api/meals/[id] (#102) on D1.
// An unauthenticated call on every handler is a 401 and leaves every table
// unchanged.
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as meals from "../route";
import * as meal from "../[id]/route";

const FAM = "mld1-family";
const FAM2 = "mld1-family-2";
const PARENT = "mld1-parent";
const OTHER = "mld1-other";
const MEAL = "mld1-meal";

const today = new Date().toISOString().slice(0, 10);
const newMeal = { date: today, meal_type: "lunch", recipe_name: "Soup" };

describe("meals — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { meals: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { meals: true }, members: [{ id: OTHER, role: "parent" }] });
    const date = new Date(`${today}T00:00:00Z`);
    d1.insert("FamilyMeal", [
      { id: MEAL, family_id: FAM, date, meal_type: "dinner", recipe_name: "Home pasta", created_by: PARENT },
      { id: "mld1-meal-2", family_id: FAM2, date, meal_type: "dinner", recipe_name: "FOREIGN pasta", created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    expect((await meals.GET(routeRequest("/api/meals"))).status).toBe(401);
    expect((await meals.POST(routeRequest("/api/meals", { body: newMeal }))).status).toBe(401);
    expect((await meal.GET(routeRequest("/api/meals/x", { query: { id: MEAL } }))).status).toBe(401);
    expect((await meal.PATCH(routeRequest("/api/meals/x", { method: "PATCH", body: { id: MEAL, notes: "x" } }))).status).toBe(401);
    expect((await meal.DELETE(routeRequest("/api/meals/x", { method: "DELETE", query: { id: MEAL } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's meals", async () => {
    const res = await meals.GET(routeRequest("/api/meals", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home pasta");
    expect(text).not.toContain("FOREIGN");
  });
});
