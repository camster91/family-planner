/**
 * Reviewed food plan apply on D1 (ported from the PostgreSQL
 * persist.integration.test.ts, retire-postgres step 3).
 *
 * reviewD1FoodPlanWrite seals a real server review; applyD1FoodPlan writes
 * meals, prep rows and grocery children in one person-effect batch. The
 * PostgreSQL suite injected a fixture source guard; D1 has none, so "the
 * source changed" and "the lease expired" are driven through the real seal.
 *
 * D1 differs from PostgreSQL in two places, both asserted below:
 * - an unverified email on a prep apply is 403 FORBIDDEN (PostgreSQL 401);
 * - a stored receipt replays to the same person after a token_version bump
 *   when the session carries the new generation (PostgreSQL refuses it).
 */
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { defaultFeatures } from "@/lib/features";
import { applyD1FoodPlan, reviewD1FoodPlanWrite } from "@/lib/cloudflare/food-planning";
import { undoD1FoodGroceryAdd } from "@/lib/cloudflare/food-recovery";
import { FOOD_APPLY_ACTION } from "../apply-contract";
import { foodApplyReceipt, reviewedFoodWrite, type ReviewedFoodWrite } from "../apply-contract";

const FAMILY = "food-save-d1-family";
const OTHER_FAMILY = "food-save-d1-other";
const USER = "food-save-d1-parent";
const OTHER_USER = "food-save-d1-other-parent";
const INGREDIENT = "food-save-d1-rice";
const RECIPE = "food-save-d1-recipe";
const LIST = "food-save-d1-list";
const FOREIGN_LIST = "food-save-d1-foreign-list";
const actor = { familyId: FAMILY, userId: USER, role: "parent", generation: 0 };
const now = new Date("2026-10-22T12:00:00Z");
const OWNER_SCOPE = "a".repeat(64);

describe("food plan canonical atomic write composition (D1)", () => {
  const d1 = useD1();
  const previous = process.env.FAMILY_FOOD_PLANNING_READY;
  let keys = 0;
  const nextKey = () => `food-save-d1-key-${++keys}`;

  beforeAll(() => {
    process.env.FAMILY_FOOD_PLANNING_READY = "1";
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.FAMILY_FOOD_PLANNING_READY;
    else process.env.FAMILY_FOOD_PLANNING_READY = previous;
  });
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"],
      now,
    });
    process.env.FAMILY_FOOD_PLANNING_READY = "1";
    const features = { ...defaultFeatures(), meals: true, inventory: true, lists: true };
    d1.seed.household({ id: FAMILY, name: "Synthetic food save", features, members: [{ id: USER, role: "parent" }] });
    d1.seed.household({ id: OTHER_FAMILY, name: "Foreign synthetic household", features, members: [{ id: OTHER_USER, role: "parent" }] });
    d1.run('UPDATE "User" SET email_verified = 1 WHERE id IN (?, ?)', USER, OTHER_USER);
    d1.insert("Ingredient", { id: INGREDIENT, family_id: FAMILY, name: "Fixture rice", unit: "g" });
    d1.insert("Recipe", { id: RECIPE, family_id: FAMILY, created_by: USER, title: "Fixture rice", servings: 2 });
    d1.insert("RecipeIngredient", { id: `${RECIPE}-line`, recipe_id: RECIPE, ingredient_id: INGREDIENT, amount: 100, unit: "g" });
    d1.insert("List", [
      { id: LIST, family_id: FAMILY, created_by: USER, name: "Fixture groceries", type: "grocery" },
      { id: FOREIGN_LIST, family_id: OTHER_FAMILY, created_by: OTHER_USER, name: "Private foreign list", type: "grocery" },
    ]);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function mealsInput(): ReviewedFoodWrite {
    return reviewedFoodWrite.parse({
      sourceRequest: {
        plan: {
          timeZone: "UTC",
          slots: [0, 1].map((i) => ({ key: `slot-${i}`, date: `2026-10-${23 + i}`, mealType: "dinner", servings: 4, recipeId: RECIPE })),
        },
      },
      protocol: "herewoven.food-apply.v1",
      mode: "meals",
      reviewProof: "pending-server-review",
      meals: [0, 1].map((i) => ({
        key: `slot-${i}`,
        input: {
          protocol: "herewoven.meal-create.v1",
          expected_user_id: USER,
          expected_family_id: FAMILY,
          issued_at: now.toISOString(),
          date: `2026-10-${23 + i}`,
          meal_type: "dinner",
          recipe_id: RECIPE,
          servings: 4,
        },
      })),
      groceries: [{ key: "slot-0", listId: LIST, ingredientIds: [INGREDIENT] }],
    });
  }
  const review = async (body: ReviewedFoodWrite, who = actor) =>
    reviewedFoodWrite.parse((await reviewD1FoodPlanWrite(d1.db, who, body, now)).input);
  const meals = () => d1.count("FamilyMeal", "family_id = ?", FAMILY);
  const receipts = () => d1.count("IdempotencyRecord", "scope = ? AND action = ?", `user:${USER}`, FOOD_APPLY_ACTION);
  const listItems = (listId: string) => d1.count("ListItem", "list_id = ?", listId);

  it("refuses a grocery selection that is not part of the reviewed plan and writes nothing", async () => {
    const body = mealsInput();
    body.groceries[0].ingredientIds = ["missing-ingredient"];
    await expect(review(body)).rejects.toThrow();
    expect(meals()).toBe(0);
    expect(receipts()).toBe(0);
    expect(listItems(LIST)).toBe(0);
  });

  it("does not disclose a foreign list: it is refused like a missing list and nothing is written", async () => {
    const outcomes: string[] = [];
    for (const selected of [FOREIGN_LIST, "missing-fixture-list"]) {
      const body = mealsInput();
      body.groceries[0].listId = selected;
      outcomes.push(await review(body).then(() => "reviewed", (error: Error) => `${error.constructor.name}:${error.message}`));
    }
    expect(outcomes[0]).not.toBe("reviewed");
    expect(outcomes[0]).toBe(outcomes[1]);
    expect(meals()).toBe(0);
    expect(listItems(FOREIGN_LIST)).toBe(0);
  });

  it("binds apply to the exact sealed command before any effect", async () => {
    const sealed = await review(mealsInput());
    const changed = reviewedFoodWrite.parse({ ...sealed, reviewProof: "different-fixture-proof" });
    await expect(applyD1FoodPlan(d1.db, actor, changed, nextKey())).rejects.toThrow();
    const tampered = reviewedFoodWrite.parse({ ...sealed, groceries: [] });
    await expect(applyD1FoodPlan(d1.db, actor, tampered, nextKey())).rejects.toThrow();
    expect(meals()).toBe(0);
    expect(receipts()).toBe(0);
  });

  it("commits meals with full scaled groceries, undoes the grocery child, and replays without recreating a deleted meal", async () => {
    const sealed = await review(mealsInput());
    const key = nextKey();
    const result = await applyD1FoodPlan(d1.db, actor, sealed, key);
    expect(result.status).toBe(201);
    const saved = foodApplyReceipt.parse(result.body);
    expect(saved.meals).toHaveLength(2);
    expect(meals()).toBe(2);
    const grocery = saved.groceries[0];
    expect(d1.get('SELECT amount, unit, meal_id FROM "ListItem" WHERE source_request_id = ?', grocery.requestId))
      .toEqual({ amount: 200, unit: "g", meal_id: saved.meals[0].mealId });

    const undone = await undoD1FoodGroceryAdd(d1.db, actor, { kind: "food-plan", key, body: JSON.stringify(sealed) }, grocery.requestId, OWNER_SCOPE);
    expect(undone.result).toMatchObject({ kind: "done", removedCount: 1 });
    expect(d1.count("ListItem", "source_request_id = ?", grocery.requestId)).toBe(0);

    // A deleted target and a paused rollout do not turn the replay into a new effect.
    d1.run('DELETE FROM "FamilyMeal" WHERE id = ?', saved.meals[0].mealId);
    process.env.FAMILY_FOOD_PLANNING_READY = "0";
    const replay = await applyD1FoodPlan(d1.db, actor, sealed, key);
    expect(replay.replayed).toBe(true);
    expect(replay.body).toEqual(saved);
    expect(d1.count("FamilyMeal", "id = ?", saved.meals[0].mealId)).toBe(0);
    // A session from another generation is refused before any replay.
    const stale = await applyD1FoodPlan(d1.db, { ...actor, generation: 1 }, sealed, key);
    expect(stale).toMatchObject({ status: 403, body: { error: { code: "AUTH_CONTEXT_CHANGED" } }, replayed: false });
  });

  it("refuses an old-generation session after a token_version bump; the new generation gets the stored receipt", async () => {
    const body = mealsInput();
    body.groceries = [];
    const sealed = await review(body);
    const key = nextKey();
    const first = await applyD1FoodPlan(d1.db, actor, sealed, key);
    expect(first.status).toBe(201);
    d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', USER);
    expect((await applyD1FoodPlan(d1.db, actor, sealed, key)).status).toBe(403);
    // D1 differs: PostgreSQL refuses this replay into the new generation. The
    // D1 receipt coordinator replays the same person's stored receipt; it
    // creates nothing new.
    const replay = await applyD1FoodPlan(d1.db, { ...actor, generation: 1 }, sealed, key);
    expect(replay).toMatchObject({ status: 201, replayed: true });
    expect(meals()).toBe(2);
  });

  it("refuses every effect when the source changed or the review lease expired before apply", async () => {
    const changed = await review(mealsInput());
    d1.run('UPDATE "Ingredient" SET name = ? WHERE id = ?', "Changed rice", INGREDIENT);
    await expect(applyD1FoodPlan(d1.db, actor, changed, nextKey())).rejects.toThrow();
    expect(meals()).toBe(0);

    const expiring = await review(mealsInput());
    jest.setSystemTime(new Date(now.getTime() + 24 * 60 * 60 * 1000));
    await expect(applyD1FoodPlan(d1.db, actor, expiring, nextKey())).rejects.toThrow();
    expect(meals()).toBe(0);
    expect(receipts()).toBe(0);
  });

  it("creates one unprepared multi-dish session without recording eaten food or stock consumption", async () => {
    const body = reviewedFoodWrite.parse({
      sourceRequest: {
        plan: {
          timeZone: "UTC",
          mode: "prep",
          slots: ["a", "b"].map((key) => ({ key, date: "2026-10-23", mealType: "dinner", servings: 4, recipeId: RECIPE })),
        },
      },
      protocol: "herewoven.food-apply.v1",
      mode: "prep",
      reviewProof: "pending-server-review",
      dishKeys: ["a", "b"],
      groceries: [{ key: "a", listId: LIST, ingredientIds: [INGREDIENT] }],
      input: {
        expected_user_id: USER,
        expected_family_id: FAMILY,
        prepared_on: "2026-10-23",
        next_prep_on: "2026-10-30",
        dishes: ["a", "b"].map((name) => ({ name, recipe_id: RECIPE, total_servings: 4, reserve_storage: "fridge", meals: [] })),
      },
    });
    const sealed = await review(body);
    const key = nextKey();
    const result = await applyD1FoodPlan(d1.db, actor, sealed, key);
    expect(result.status).toBe(201);
    const saved = foodApplyReceipt.parse(result.body);
    expect(saved.prep?.dishes).toHaveLength(2);
    expect(d1.get('SELECT prepared_at, next_prep_on FROM "MealPrepSession" WHERE id = ?', saved.prep!.sessionId))
      .toEqual({ prepared_at: null, next_prep_on: Date.parse("2026-10-30T00:00:00Z") });
    expect(d1.count("MealBatchConsumption", "family_id = ?", FAMILY)).toBe(0);
    expect(d1.get('SELECT amount, source_key FROM "ListItem" WHERE source_request_id = ?', saved.groceries[0].requestId))
      .toEqual({ amount: 200, source_key: `batch:${saved.prep!.dishes[0].batchId}` });

    // D1 differs: PostgreSQL answers 401 here; D1's apply authority is 403.
    d1.run('UPDATE "User" SET email_verified = 0 WHERE id = ?', USER);
    expect(await applyD1FoodPlan(d1.db, actor, sealed, key)).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN" } }, replayed: false });
  });
});
