/**
 * Recipe evidence at prep completion on D1 (ported from the PostgreSQL
 * meal-recipe-history.integration.test.ts, retire-postgres step 3).
 *
 * The Postgres suite drove persistMealPrepInTx with a pre-made receipt; on D1
 * the twin is mutateD1MealPrep (the same plan/apply as /api/meals/bulk), keyed
 * by an Idempotency-Key. A second "prepared" request after preparation uses a
 * fresh key so it is evaluated against the stored state, not replayed.
 */
import { randomUUID } from "node:crypto";
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { mutateD1MealPrep } from "@/lib/cloudflare/meal-bulk";
import { createMealPrepSchema } from "@/lib/meal-batches";
import { mealRecipeSnapshot } from "@/lib/meal-recipe-history-contract";

const family = "fx-history-family", other = "fx-history-other";
const user = "fx-history-parent", otherUser = "fx-history-other-parent";
const actor = { familyId: family, userId: user, role: "parent", generation: 0 };
const context = { expected_family_id: family, expected_user_id: user };

describe("recipe evidence at prep completion on D1", () => {
  const d1 = useD1();
  const prepare = (sessionId: string) =>
    mutateD1MealPrep(actor, { ...context, action: "prepared", session_id: sessionId }, randomUUID(), d1.db);
  const batch = (id: string) =>
    d1.get<{ recipe_id: string | null; recipe_snapshot: string | null; recipe_snapshot_at: number | null; total_servings: number }>(
      'SELECT recipe_id, recipe_snapshot, recipe_snapshot_at, total_servings FROM "MealBatch" WHERE id = ?', id)!;

  function recipe(title = "Original soup") {
    const id = randomUUID(), ingredient = randomUUID();
    d1.insert("Recipe", {
      id, family_id: family, created_by: user, title, instructions: "Simmer gently.", servings: 4, revision: 3,
      source_url: "https://recipes.example.test/soup?utm_source=fixture",
    });
    d1.insert("Ingredient", { id: ingredient, family_id: family, name: `Beans ${ingredient}`, unit: "cups" });
    d1.insert("RecipeIngredient", { id: randomUUID(), recipe_id: id, ingredient_id: ingredient, amount: 2, unit: "cups" });
    return id;
  }

  async function plan(recipeIds: string[]) {
    const response = await mutateD1MealPrep(actor, createMealPrepSchema.parse({
      ...context,
      prepared_on: "2026-10-19",
      next_prep_on: null,
      dishes: recipeIds.map((recipe_id) => ({ name: "Soup", recipe_id, total_servings: 8, reserve_storage: "freezer", meals: [] })),
    }), randomUUID(), d1.db);
    expect(response.status).toBe(201);
    return response.body as { sessionId: string; batchIds: string[] };
  }

  beforeEach(() => {
    d1.seed.household({ id: family, features: { meals: true }, members: [{ id: user, role: "parent", email_verified: true }] });
    d1.seed.household({ id: other, features: { meals: true }, members: [{ id: otherUser, role: "parent", email_verified: true }] });
  });

  it("freezes recipe and ingredient details and never recaptures on later prep requests", async () => {
    const source = recipe();
    const p = await plan([source]);
    expect((await prepare(p.sessionId)).status).toBe(200);
    const saved = batch(p.batchIds[0]);
    expect(saved.recipe_snapshot_at).not.toBeNull();
    const snapshot = mealRecipeSnapshot.parse(JSON.parse(saved.recipe_snapshot!));
    expect(snapshot.recipe).toMatchObject({
      title: "Original soup",
      revision: 3,
      instructions: "Simmer gently.",
      source_url: "https://recipes.example.test/soup",
    });
    expect(snapshot.recipe.ingredients[0]).toMatchObject({ amount: 2, unit: "cups" });

    d1.run('UPDATE "Recipe" SET title = ?, revision = 4, instructions = ? WHERE id = ?', "Changed soup", "A different method.", source);
    d1.run('UPDATE "RecipeIngredient" SET amount = 9 WHERE recipe_id = ?', source);
    expect((await prepare(p.sessionId)).status).toBe(200);
    d1.run('DELETE FROM "Recipe" WHERE id = ?', source);
    const retained = batch(p.batchIds[0]);
    expect(retained.recipe_id).toBeNull();
    expect(retained.recipe_snapshot).toEqual(saved.recipe_snapshot);
    expect(retained.recipe_snapshot_at).toEqual(saved.recipe_snapshot_at);
    expect(retained.total_servings).toBe(8);
  });

  it("refuses the entire preparation if a later dish cannot be recorded", async () => {
    const first = recipe();
    const second = recipe("Invalid legacy details");
    const p = await plan([first, second]);
    d1.run('UPDATE "Recipe" SET instructions = ? WHERE id = ?', "x".repeat(20001), second);
    const refused = await prepare(p.sessionId);
    expect(refused).toMatchObject({ status: 409, body: { error: { code: "RECIPE_HISTORY_UNAVAILABLE" } } });
    expect(d1.get<{ prepared_at: number | null }>('SELECT prepared_at FROM "MealPrepSession" WHERE id = ?', p.sessionId)!.prepared_at).toBeNull();
    for (const id of p.batchIds) expect(batch(id)).toMatchObject({ recipe_snapshot: null, recipe_snapshot_at: null });
  });

  it("never invents a snapshot for an already prepared legacy session", async () => {
    const source = recipe();
    const p = await plan([source]);
    d1.run('UPDATE "MealPrepSession" SET prepared_at = ? WHERE id = ?', Date.now(), p.sessionId);
    expect((await prepare(p.sessionId)).status).toBe(200);
    expect(batch(p.batchIds[0])).toMatchObject({ recipe_snapshot: null, recipe_snapshot_at: null });
  });

  it("another household cannot prepare the session or read its evidence", async () => {
    const p = await plan([recipe()]);
    const foreign = { familyId: other, userId: otherUser, role: "parent", generation: 0 };
    const refused = await mutateD1MealPrep(foreign,
      { expected_family_id: other, expected_user_id: otherUser, action: "prepared", session_id: p.sessionId }, randomUUID(), d1.db);
    expect(refused.status).toBe(404);
    expect(d1.get<{ prepared_at: number | null }>('SELECT prepared_at FROM "MealPrepSession" WHERE id = ?', p.sessionId)!.prepared_at).toBeNull();
    expect(batch(p.batchIds[0]).recipe_snapshot).toBeNull();
  });
});
