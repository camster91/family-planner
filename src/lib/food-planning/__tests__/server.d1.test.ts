/**
 * Food plan preview on D1 (ported from the PostgreSQL
 * server.integration.test.ts, retire-postgres step 3).
 *
 * previewD1FoodPlan on the real D1 migrations: it plans against owned stock
 * without writing, keeps occupied canonical slots, never resolves a foreign
 * recipe, foreign dish or departure event, refuses a replaced session
 * generation, counts prepared dishes by their explicit states, and changes its
 * source identity when a material row is edited even if the values return.
 */
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { defaultFeatures } from "@/lib/features";
import { previewD1FoodPlan } from "@/lib/cloudflare/food-planning";
import { foodPreviewRequest } from "../contract";

const FAMILY = "food-plan-d1-family";
const OTHER_FAMILY = "food-plan-d1-other";
const USER = "food-plan-d1-parent";
const OTHER_USER = "food-plan-d1-other-parent";
const INGREDIENT = "food-plan-d1-rice";
const RECIPE_A = "food-plan-d1-recipe-a";
const RECIPE_B = "food-plan-d1-recipe-b";
const FOREIGN_RECIPE = "food-plan-d1-foreign-recipe";
const actor = { userId: USER, familyId: FAMILY, role: "parent", generation: 0 };
const now = new Date("2026-10-22T12:00:00Z");
const day = (key: string) => new Date(`${key}T00:00:00Z`);

describe("food planning scoped canonical reads (D1)", () => {
  const d1 = useD1();
  const previous = process.env.FAMILY_FOOD_PLANNING_READY;

  beforeAll(() => {
    process.env.FAMILY_FOOD_PLANNING_READY = "1";
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.FAMILY_FOOD_PLANNING_READY;
    else process.env.FAMILY_FOOD_PLANNING_READY = previous;
  });

  // previewD1FoodPlan checks the wall clock against `now`; fake Date only.
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"],
      now,
    });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    const features = { ...defaultFeatures(), meals: true, inventory: true };
    d1.seed.household({ id: FAMILY, name: "Synthetic food planner", features, members: [{ id: USER, role: "parent" }] });
    d1.seed.household({ id: OTHER_FAMILY, name: "Synthetic food planner", features, members: [{ id: OTHER_USER, role: "parent" }] });
    d1.insert("Ingredient", { id: INGREDIENT, family_id: FAMILY, name: "Rice", unit: "g" });
    for (const [id, title] of [[RECIPE_A, "Synthetic rice A"], [RECIPE_B, "Synthetic rice B"]]) {
      d1.insert("Recipe", { id, family_id: FAMILY, created_by: USER, title, servings: 2, prep_time: 5, cook_time: 15 });
      d1.insert("RecipeIngredient", { id: `${id}-line`, recipe_id: id, ingredient_id: INGREDIENT, amount: 100, unit: "g" });
    }
    d1.insert("Recipe", { id: FOREIGN_RECIPE, family_id: OTHER_FAMILY, created_by: OTHER_USER, title: "Foreign fixture recipe", servings: 2 });
    d1.insert("InventoryItem", { id: "food-plan-d1-stock", family_id: FAMILY, name: "Rice", ingredient_id: INGREDIENT, amount: 150, unit: "g", status: "active", added_by: USER });
  });

  const query = () =>
    foodPreviewRequest.parse({
      recipeIds: [RECIPE_A, RECIPE_B],
      plan: {
        timeZone: "UTC",
        slots: [
          { key: "first", date: "2026-10-22", mealType: "dinner", servings: 2, recipeId: RECIPE_A },
          { key: "second", date: "2026-10-23", mealType: "dinner", servings: 2, recipeId: RECIPE_B },
        ],
      },
    });
  const preview = (request = query()) => previewD1FoodPlan(d1.db, actor, request, now);
  const stockAmount = () => d1.get<{ amount: number }>('SELECT amount FROM "InventoryItem" WHERE family_id = ?', FAMILY)!.amount;

  it("plans against owned stock without mutating stock, meals or activity, then preserves an occupied canonical slot", async () => {
    const result = await preview();
    expect(result.plan.slots[0].choice!.ingredients[0].state).toBe("covered");
    expect(result.plan.slots[1].choice!.ingredients[0].shortfall).toBe(50);
    expect(JSON.stringify(result)).not.toContain("Foreign fixture recipe");
    expect(stockAmount()).toBe(150);
    expect(d1.count("FamilyMeal", "family_id = ?", FAMILY)).toBe(0);
    expect(d1.count("Activity", "family_id = ?", FAMILY)).toBe(0);

    d1.insert("FamilyMeal", { id: "food-plan-d1-occupied", family_id: FAMILY, created_by: USER, date: day("2026-10-23"), meal_type: "dinner", recipe_id: RECIPE_B });
    const occupied = await preview();
    expect(occupied.plan.slots[1]).toMatchObject({ choice: null, holds: ["slot-occupied"] });
    expect(occupied.snapshotRevision).not.toBe(result.snapshotRevision);
    expect(d1.count("FamilyMeal", "family_id = ?", FAMILY)).toBe(1);
  });

  it("does not resolve a foreign selected recipe or a replaced session generation", async () => {
    await expect(preview({ ...query(), recipeIds: [FOREIGN_RECIPE] })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', USER);
    await expect(preview()).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
  });

  it("counts an unprepared whole dish once, then uses explicit prepared/eaten/cancelled states without consuming inventory again", async () => {
    const session = "food-plan-d1-session", batch = "food-plan-d1-batch", allocation = "food-plan-d1-allocation";
    d1.insert("MealPrepSession", { id: session, family_id: FAMILY, created_by: USER, prepared_on: day("2026-10-22"), next_prep_on: day("2026-10-28") });
    d1.insert("MealBatch", { id: batch, family_id: FAMILY, prep_session_id: session, position: 0, name: "Synthetic pending dish", total_servings: 6, reserve_storage: "freezer", recipe_id: RECIPE_A });
    d1.insert("FamilyMeal", [
      { id: allocation, family_id: FAMILY, created_by: USER, date: day("2026-10-24"), meal_type: "dinner", recipe_id: RECIPE_A, batch_id: batch, servings: 2 },
      { id: "food-plan-d1-allocation-2", family_id: FAMILY, created_by: USER, date: day("2026-10-25"), meal_type: "dinner", recipe_id: RECIPE_A, batch_id: batch, servings: 2 },
    ]);

    const pending = await preview();
    const commitment = pending.plan.commitments.entries.filter((row) => row.id === `batch:${batch}`);
    expect(commitment).toHaveLength(1);
    expect(commitment[0].servings).toBe(6);
    expect(pending.plan.slots[0].choice!.ingredients[0].recordedAvailable).toBe(0);

    d1.run('UPDATE "MealPrepSession" SET prepared_at = ? WHERE id = ?', now.getTime(), session);
    d1.insert("MealBatchConsumption", { id: "food-plan-d1-eaten", family_id: FAMILY, batch_id: batch, meal_id: allocation, servings: 1, created_by: USER });
    const ready = await preview();
    expect(ready.plan.commitments.entries.some((row) => row.id === `batch:${batch}`)).toBe(false);
    expect(ready.plan.commitments.prepared.find((row) => row.batchId === batch)).toMatchObject({
      total: 6, eaten: 1, planned: 3, remaining: 5, unplanned: 2, nextPrepOn: "2026-10-28", recipeHistoryRecorded: false,
    });

    d1.run('UPDATE "MealBatchConsumption" SET cancelled_at = ? WHERE id = ?', now.getTime(), "food-plan-d1-eaten");
    const undone = await preview();
    expect(undone.plan.commitments.prepared.find((row) => row.batchId === batch)).toMatchObject({ eaten: 0, planned: 4, remaining: 6, unplanned: 2 });
    expect(stockAmount()).toBe(150);
    expect(undone.snapshotRevision).not.toBe(ready.snapshotRevision);
  });

  it("never projects a foreign dish hung off an owned prep session", async () => {
    // D1 differs: PostgreSQL refuses the whole preview (UNAVAILABLE) for this
    // corrupted cross-household graph. D1 reads batches by family_id, so the
    // foreign batch is simply not part of the plan; its label never appears.
    d1.insert("MealPrepSession", { id: "food-plan-d1-own-session", family_id: FAMILY, created_by: USER, prepared_on: day("2026-10-22") });
    d1.insert("MealBatch", { id: "food-plan-d1-foreign-batch", family_id: OTHER_FAMILY, prep_session_id: "food-plan-d1-own-session", position: 0, name: "Foreign private dish", total_servings: 4, recipe_id: FOREIGN_RECIPE });
    const result = await preview();
    expect(JSON.stringify(result)).not.toContain("Foreign private dish");
    expect(JSON.stringify(result)).not.toContain("food-plan-d1-foreign-batch");
  });

  it("uses owned canonical events and material epochs for a departure window, and refuses a foreign departure identity", async () => {
    const at = (iso: string) => new Date(iso);
    d1.insert("Event", [
      { id: "food-plan-d1-busy", family_id: FAMILY, created_by: USER, title: "Own calendar fixture", start_time: at("2026-10-22T15:00:00Z"), end_time: at("2026-10-22T15:30:00Z"), event_type: "family" },
      { id: "food-plan-d1-departure", family_id: FAMILY, created_by: USER, title: "Chosen canonical departure", start_time: at("2026-10-22T17:00:00Z"), end_time: at("2026-10-22T18:00:00Z"), event_type: "family" },
      { id: "food-plan-d1-foreign-event", family_id: OTHER_FAMILY, created_by: OTHER_USER, title: "Foreign calendar fixture", start_time: at("2026-10-22T15:00:00Z"), end_time: at("2026-10-22T18:00:00Z"), event_type: "family" },
    ]);
    const timed = foodPreviewRequest.parse({
      recipeIds: [RECIPE_A],
      plan: {
        timeZone: "UTC",
        slots: [{
          key: "timed", date: "2026-10-22", mealType: "dinner", servings: 2, recipeId: RECIPE_A,
          timing: {
            start: "2026-10-22T15:00:00Z", end: "2026-10-22T18:00:00Z", departureEventId: "food-plan-d1-departure",
            beforeCookingMinutes: 5, eatingMinutes: 10, cleanupMinutes: 5, travelMinutes: 30, departurePreparationMinutes: 10,
          },
        }],
      },
    });
    const first = await preview(timed);
    expect(first.plan.calendarChecked).toBe(true);
    expect(first.plan.slots[0].choice!.schedule).toMatchObject({
      state: "fits", start: "2026-10-22T15:30:00.000Z", finish: "2026-10-22T16:10:00.000Z", readyBy: "2026-10-22T16:20:00.000Z",
    });
    expect(JSON.stringify(first)).not.toContain("Foreign calendar fixture");

    d1.run('UPDATE "Event" SET end_time = ? WHERE id = ?', Date.parse("2026-10-22T16:10:00Z"), "food-plan-d1-busy");
    const blocked = await preview(timed);
    expect(blocked.plan.slots[0].holds).toContain("calendar-conflict");
    d1.run('UPDATE "Event" SET end_time = ? WHERE id = ?', Date.parse("2026-10-22T15:30:00Z"), "food-plan-d1-busy");
    const restored = await preview(timed);
    expect(restored.plan.slots[0].choice!.schedule!.state).toBe("fits");
    expect(restored.snapshotRevision).not.toBe(first.snapshotRevision);

    timed.plan.slots[0].timing!.departureEventId = "food-plan-d1-foreign-event";
    const unavailable = await preview(timed);
    expect(unavailable.plan.calendar!.reasons).toContain("departure-unavailable");
    expect(unavailable.plan.slots[0].choice!.schedule).toMatchObject({ state: "unknown", departure: null });
  });

  it("changes the source identity after ingredient values return to their original state", async () => {
    const first = await preview();
    d1.run('UPDATE "Ingredient" SET name = ? WHERE id = ?', "Synthetic temporary rice", INGREDIENT);
    d1.run('UPDATE "Ingredient" SET name = ? WHERE id = ?', "Rice", INGREDIENT);
    const restored = await preview();
    expect(restored.plan).toEqual(first.plan);
    expect(restored.snapshotRevision).not.toBe(first.snapshotRevision);
  });
});
