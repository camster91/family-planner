/**
 * Recipes API on D1 (ported from the PostgreSQL recipes.integration.test.ts,
 * retire-postgres step 3): household-scoped create/read/meal link/ingredient
 * replace/delete, one ingredient per normalized name under concurrent writes,
 * and the meals feature gate. Real routes, signed sessions, D1 migrations.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { GET as recipesGET, POST as recipesPOST } from "../route";
import { DELETE as recipeDELETE, GET as recipeGET, PATCH as recipePATCH } from "../[id]/route";
import { POST as mealsPOST } from "../../meals/route";
import { PATCH as mealPATCH } from "../../meals/[id]/route";

const FAM = "rcpint-family", FAM2 = "rcpint-family-2";
const PARENT = "rcpint-parent", TEEN = "rcpint-teen", OTHER = "rcpint-other";
const ON = { meals: true };

describe("recipes API on D1", () => {
  const d1 = useD1();
  const req = (as: string, body?: unknown, method?: string) => routeRequest("/api/test", { as, body, method });
  const P = (id: string) => params({ id });

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: ON, members: [{ id: PARENT, role: "parent" }, { id: TEEN, role: "teen" }] });
    d1.seed.household({ id: FAM2, features: ON, members: [{ id: OTHER, role: "parent" }] });
  });

  it("create, read, link to a meal, replace ingredients, delete: all household-scoped", async () => {
    d1.insert("Ingredient", [
      { id: "rcpint-onion", family_id: FAM, name: "Red Onion" },
      { id: "rcpint-garlic", family_id: FAM2, name: "Garlic" },
    ]);
    const created = await json(await recipesPOST(req(TEEN, {
      title: "Chili",
      prep_time: 15,
      servings: 4,
      ingredients: [{ name: " red   onion ", amount: 1 }, { name: "Beans", amount: 400, unit: "g" }],
    })));
    expect(created.status).toBe(201);
    const r = created.body.recipe;
    expect(r.ingredients.map((i: any) => i.ingredient.name).sort()).toEqual(["Beans", "Red Onion"]);
    expect(d1.count("Ingredient", "family_id = ?", FAM)).toBe(2);

    // Foreign references in bodies and cross-family reads.
    const bad = await json(await recipesPOST(req(TEEN, { title: "x", ingredients: [{ ingredient_id: "rcpint-garlic", amount: 1 }] })));
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain("Garlic");
    expect((await recipeGET(req(OTHER), P(r.id))).status).toBe(404);
    expect((await recipePATCH(req(OTHER, { title: "mine" }, "PATCH"), P(r.id))).status).toBe(404);

    // Meal link.
    const mealRes = await json(await mealsPOST(req(PARENT, { date: "2026-09-30", meal_type: "dinner", recipe_id: r.id, servings: 6 })));
    expect(mealRes.status).toBe(201);
    const m = mealRes.body.meal;
    expect(m).toMatchObject({ recipe_name: "Chili", servings: 6, recipe: { id: r.id, title: "Chili", prep_time: 15 } });
    expect((await mealsPOST(req(OTHER, { date: "2026-09-30", meal_type: "dinner", recipe_id: r.id }))).status).toBe(400);
    expect((await mealPATCH(req(OTHER, { id: m.id, notes: "x" }, "PATCH"))).status).toBe(403);

    // Replace the ingredient set.
    const after = await json(await recipePATCH(req(PARENT, { ingredients: [{ name: "Beans", amount: 800, unit: "g" }] }, "PATCH"), P(r.id)));
    expect(after.status).toBe(200);
    expect(after.body.recipe.ingredients).toHaveLength(1);
    expect(after.body.recipe.ingredients[0]).toMatchObject({ amount: 800, ingredient: { name: "Beans" } });
    expect(new Date(after.body.recipe.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(r.updated_at).getTime());

    // Teen cannot delete; parent can; the meal keeps its snapshot (FK SET NULL).
    expect((await recipeDELETE(req(TEEN, undefined, "DELETE"), P(r.id))).status).toBe(403);
    expect((await recipeDELETE(req(PARENT, undefined, "DELETE"), P(r.id))).status).toBe(200);
    expect(d1.get('SELECT recipe_id, recipe_name, servings FROM "FamilyMeal" WHERE id = ?', m.id)).toEqual({ recipe_id: null, recipe_name: "Chili", servings: 6 });
    expect(d1.count("RecipeIngredient", "recipe_id = ?", r.id)).toBe(0);
  });

  it("concurrent writes of the same ingredient in different casing create one ingredient", async () => {
    const variants = (w: string) => [w, w.toLowerCase(), ` ${w.toUpperCase()} `, w.replace(" ", "  ")];
    for (const word of ["Brown Sugar", "Sea Salt"]) {
      const results = await Promise.all(
        variants(word).map((name, i) => recipesPOST(req(PARENT, { title: `${word} ${i}`, ingredients: [{ name, amount: 1 }] }))),
      );
      expect(results.map((r) => r.status)).toEqual(variants(word).map(() => 201));
      expect(d1.count("Ingredient", "family_id = ? AND lower(name) LIKE ?", FAM, `%${word.split(" ")[1].toLowerCase()}%`)).toBe(1);
    }
  });

  it("the meals feature gate is enforced from the stored family flags", async () => {
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ meals: false }), FAM);
    expect((await recipesGET(req(PARENT))).status).toBe(403);
    expect((await recipesPOST(req(PARENT, { title: "x" }))).status).toBe(403);
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ meals: true }), FAM);
    expect((await recipesGET(req(PARENT))).status).toBe(200);
  });
});
