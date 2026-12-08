/**
 * POST /api/lists/items/from-recipe, /undo-add and /default-grocery on D1
 * (ADR-0007 child D, #253; ported from the PostgreSQL
 * from-recipe.integration.test.ts, retire-postgres step 3).
 *
 * Real routes, signed sessions and the D1 migrations: keyed replay, the
 * partial unique index ListItem_open_recipe_source_key under racing keys,
 * one default grocery list per household under racing first adds (the
 * Postgres advisory lock becomes the D1 guarded batch), the undo window, and
 * batch atomicity when the plan fails.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { POST as fromRecipePOST } from "../items/from-recipe/route";
import { POST as undoPOST } from "../items/undo-add/route";
import { POST as defaultGroceryPOST } from "../default-grocery/route";

const FAM = "frint-family", FAM2 = "frint-family-2", FAM3 = "frint-family-3";
const PARENT = "frint-parent", CHILD = "frint-child", OTHER = "frint-other", LONER = "frint-fam3-parent";
const LIST = "frint-list", RECIPE = "frint-recipe", RECIPE3 = "frint-recipe-3";
const MEAL1 = "frint-meal-1", MEAL2 = "frint-meal-2";
const ING = ["frint-ing-onion", "frint-ing-rice", "frint-ing-beans"];
const FEATURES = { lists: true, meals: true };

let keySeq = 0;
const newKey = () => `00000000-0000-4000-8000-${(++keySeq).toString().padStart(12, "0")}`;

describe("recipe -> grocery add on D1", () => {
  const d1 = useD1();
  const add = (as: string, body: unknown, key?: string) =>
    fromRecipePOST(routeRequest("/api/lists/items/from-recipe", { as, body, headers: key ? { "Idempotency-Key": key } : undefined }));
  const undo = (as: string, requestId: string) => undoPOST(routeRequest("/api/lists/items/undo-add", { as, body: { requestId } }));
  const open = (where = "1=1", ...p: unknown[]) =>
    d1.count("ListItem", `list_id = ? AND checked = 0 AND source = 'recipe' AND ${where}`, LIST, ...p);

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: FEATURES, members: [{ id: PARENT, role: "parent" }, { id: CHILD, role: "child" }] });
    d1.seed.household({ id: FAM2, features: FEATURES, members: [{ id: OTHER, role: "parent" }] });
    d1.seed.household({ id: FAM3, features: FEATURES, members: [{ id: LONER, role: "parent" }] });
    d1.insert("List", { id: LIST, family_id: FAM, name: "Groceries", type: "grocery", created_by: PARENT });
    d1.insert("Ingredient", [
      { id: ING[0], family_id: FAM, name: "Onion", unit: "pcs" },
      { id: ING[1], family_id: FAM, name: "Rice", unit: "g" },
      { id: ING[2], family_id: FAM, name: "Black Beans" },
      { id: "frint-ing-3", family_id: FAM3, name: "Salt" },
    ]);
    d1.insert("Recipe", [
      { id: RECIPE, family_id: FAM, title: "Burrito bowl", servings: 4, created_by: PARENT },
      { id: RECIPE3, family_id: FAM3, title: "Salted water", servings: 1, created_by: LONER },
    ]);
    d1.insert("RecipeIngredient", [
      { id: "frint-ri-0", recipe_id: RECIPE, ingredient_id: ING[0], amount: 2 },
      { id: "frint-ri-1", recipe_id: RECIPE, ingredient_id: ING[1], amount: 300, unit: "g" },
      { id: "frint-ri-2", recipe_id: RECIPE, ingredient_id: ING[2], amount: 1, unit: "can" },
      { id: "frint-ri-3", recipe_id: RECIPE3, ingredient_id: "frint-ing-3", amount: 1 },
    ]);
    d1.insert("FamilyMeal", [
      { id: MEAL1, family_id: FAM, date: new Date("2026-10-01"), meal_type: "dinner", recipe_id: RECIPE, servings: 8, created_by: PARENT },
      { id: MEAL2, family_id: FAM, date: new Date("2026-10-02"), meal_type: "dinner", recipe_id: RECIPE, created_by: PARENT },
    ]);
  });

  it("concurrent requests with one key write one set of rows; later retries replay", async () => {
    const key = newKey();
    const body = { recipeId: RECIPE, mealId: MEAL1, listId: LIST };
    const responses = await Promise.all(Array.from({ length: 4 }, () => add(PARENT, body, key)));
    const originals = responses.filter((r) => r.status === 201 && r.headers.get("Idempotency-Replayed") === null);
    expect(originals).toHaveLength(1);
    for (const r of responses) {
      if (r === originals[0]) continue;
      expect(r.status === 409 || r.headers.get("Idempotency-Replayed") === "true").toBe(true);
    }
    const first = (await json(originals[0])).body;
    expect(first).toMatchObject({ listId: LIST, createdCount: 3, alreadyOnListCount: 0, possibleDuplicates: [] });
    expect(open()).toBe(3);

    // Meal servings (8) over recipe servings (4) doubles the amounts.
    const rows = d1.all<Record<string, unknown>>('SELECT * FROM "ListItem" WHERE list_id = ? ORDER BY content', LIST);
    expect(rows.map((r) => [r.content, r.amount, r.unit])).toEqual([
      ["Black Beans", 2, "can"],
      ["Onion", 4, "pcs"],
      ["Rice", 600, "g"],
    ]);
    for (const r of rows)
      expect(r).toMatchObject({
        source: "recipe",
        source_key: `meal:${MEAL1}`,
        source_request_id: first.requestId,
        recipe_id: RECIPE,
        meal_id: MEAL1,
        added_by: PARENT,
        quantity: 1,
      });

    const replay = await add(PARENT, body, key);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(first);
    expect(open()).toBe(3);

    const reused = await add(PARENT, { ...body, servings: 2 }, key);
    expect(reused.status).toBe(422);
    expect((await json(reused)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(open()).toBe(3);
  });

  it("different keys racing for the same meal leave one open row per ingredient", async () => {
    const body = { recipeId: RECIPE, mealId: MEAL1, listId: LIST };
    const responses = await Promise.all(Array.from({ length: 4 }, () => add(PARENT, body, newKey())));
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const bodies = await Promise.all(responses.map(async (r) => (await json(r)).body));
    expect(bodies.reduce((s, b) => s + b.createdCount, 0)).toBe(3);
    expect(bodies.reduce((s, b) => s + b.alreadyOnListCount, 0)).toBe(4 * 3 - 3);
    for (const ing of ING) expect(open("ingredient_id = ?", ing)).toBe(1);
  });

  it("checked rows do not block, another meal gets its own rows, a free-text lookalike is flagged", async () => {
    d1.insert("ListItem", { id: "frint-free-onion", list_id: LIST, content: "  onion ", added_by: PARENT, position: 0 });
    const aBody = (await json(await add(PARENT, { recipeId: RECIPE, mealId: MEAL1, listId: LIST }, newKey()))).body;
    expect(aBody.createdCount).toBe(3);
    expect(aBody.possibleDuplicates).toHaveLength(1);
    expect(aBody.possibleDuplicates[0].ingredientId).toBe(ING[0]);
    // Not merged: the free-text row and the recipe row both exist.
    expect(d1.count("ListItem", "list_id = ? AND checked = 0", LIST)).toBe(4);

    // Bought: ticked rows leave the partial index, so a new add is not blocked.
    d1.run('UPDATE "ListItem" SET checked = 1 WHERE list_id = ? AND source_key = ?', LIST, `meal:${MEAL1}`);
    const again = (await json(await add(PARENT, { recipeId: RECIPE, mealId: MEAL1, listId: LIST }, newKey()))).body;
    expect(again).toMatchObject({ createdCount: 3, alreadyOnListCount: 0 });

    // A different meal (no meal servings: recipe servings) adds its own rows.
    const other = (await json(await add(CHILD, { recipeId: RECIPE, mealId: MEAL2, listId: LIST }, newKey()))).body;
    expect(other).toMatchObject({ createdCount: 3, alreadyOnListCount: 0 });
    expect(open("source_key = ? AND ingredient_id = ? AND amount = 300", `meal:${MEAL2}`, ING[1])).toBe(1);
    // The recipe itself (no meal) is a third source.
    const recipeOnly = (await json(await add(PARENT, { recipeId: RECIPE, listId: LIST, ingredientIds: [ING[2]] }, newKey()))).body;
    expect(recipeOnly).toMatchObject({ createdCount: 1, alreadyOnListCount: 0 });
    expect(open("source_key = ?", `recipe:${RECIPE}`)).toBe(1);
  });

  it("concurrent first adds in a household without a grocery list create exactly one list", async () => {
    const responses = await Promise.all([
      ...Array.from({ length: 3 }, () => add(LONER, { recipeId: RECIPE3 }, newKey())),
      ...Array.from({ length: 2 }, () => defaultGroceryPOST(routeRequest("/api/lists/default-grocery", { as: LONER, method: "POST" }))),
    ]);
    expect(responses.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    const lists = d1.all<{ id: string; name: string; type: string }>('SELECT id, name, type FROM "List" WHERE family_id = ?', FAM3);
    expect(lists).toHaveLength(1);
    expect(lists[0]).toMatchObject({ name: "Groceries", type: "grocery" });
    expect(d1.count("ListItem", "list_id = ? AND checked = 0", lists[0].id)).toBe(1);
  });

  it("the default grocery list prefers an existing grocery list over a newer shopping list", async () => {
    const first = (await json(await defaultGroceryPOST(routeRequest("/api/lists/default-grocery", { as: LONER, method: "POST" })))).body;
    d1.insert("List", { id: "frint-shop", family_id: FAM3, name: "Shop", type: "shopping", created_by: LONER, updated_at: new Date(Date.now() + 60_000) });
    const again = (await json(await defaultGroceryPOST(routeRequest("/api/lists/default-grocery", { as: LONER, method: "POST" })))).body;
    expect(again.list).toMatchObject({ id: first.list.id, name: "Groceries", type: "grocery" });
    expect(again.created).toBe(false);
    expect(d1.count("List", "family_id = ?", FAM3)).toBe(2);
  });

  it("undo removes only that request's unchecked rows, only for its author, only within 10 minutes", async () => {
    const first = (await json(await add(PARENT, { recipeId: RECIPE, mealId: MEAL1, listId: LIST }, newKey()))).body;
    const second = (await json(await add(PARENT, { recipeId: RECIPE, mealId: MEAL2, listId: LIST }, newKey()))).body;
    d1.run('UPDATE "ListItem" SET checked = 1 WHERE source_request_id = ? AND ingredient_id = ?', first.requestId, ING[0]);

    // Another member of the household, and another household.
    expect((await undo(CHILD, first.requestId)).status).toBe(403);
    expect((await undo(OTHER, first.requestId)).status).toBe(404);

    const undone = await undo(PARENT, first.requestId);
    expect(await json(undone)).toEqual({ status: 200, body: { requestId: first.requestId, removedCount: 2, keptCheckedCount: 1 } });
    expect(d1.count("ListItem", "source_request_id = ?", first.requestId)).toBe(1);
    expect(d1.count("ListItem", "source_request_id = ?", second.requestId)).toBe(3);
    // Retrying the undo is harmless.
    expect((await json(await undo(PARENT, first.requestId))).body).toMatchObject({ removedCount: 0 });

    // Older than the window: refused, rows kept.
    d1.run('UPDATE "IdempotencyRecord" SET created_at = ? WHERE id = ?', Date.now() - 11 * 60 * 1000, second.requestId);
    const late = await undo(PARENT, second.requestId);
    expect(late.status).toBe(409);
    expect((await json(late)).body.error.code).toBe("UNDO_WINDOW_EXPIRED");
    expect(d1.count("ListItem", "source_request_id = ?", second.requestId)).toBe(3);
  });

  it("a failure while planning writes nothing, so a same-key retry writes undoable rows", async () => {
    const backfill = require("@/lib/backfill/meals-groceries");
    // An open list row makes the lookalike scan run normalizeName.
    d1.insert("ListItem", { id: "frint-free-bread", list_id: LIST, content: "Bread", added_by: PARENT, checked: true });
    const spy = jest.spyOn(backfill, "normalizeName").mockImplementationOnce(() => {
      throw new Error("lookalike scan failed");
    });
    const key = newKey();
    const body = { recipeId: RECIPE, mealId: MEAL1, listId: LIST };
    try {
      expect((await add(PARENT, body, key)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(open()).toBe(0);
    expect(d1.count("IdempotencyRecord", "key = ?", key)).toBe(0);

    const retry = await add(PARENT, body, key);
    expect(retry.status).toBe(201);
    const added = (await json(retry)).body;
    expect(added).toMatchObject({ createdCount: 3, alreadyOnListCount: 0 });
    // The undo expiry is absolute: the request record's creation + 10 minutes.
    const record = d1.get<{ created_at: number }>('SELECT created_at FROM "IdempotencyRecord" WHERE id = ?', added.requestId)!;
    expect(Date.parse(added.undoExpiresAt)).toBe(record.created_at + 10 * 60 * 1000);
    expect((await json(await undo(PARENT, added.requestId))).body).toMatchObject({ removedCount: 3 });
    expect(open()).toBe(0);
  });

  it("foreign recipe, meal and list ids are refused without writing", async () => {
    const before = d1.count("ListItem");
    expect((await add(OTHER, { recipeId: RECIPE }, newKey())).status).toBe(404);
    expect((await add(LONER, { recipeId: RECIPE3, mealId: MEAL1 }, newKey())).status).toBe(404);
    expect((await add(LONER, { recipeId: RECIPE3, listId: LIST }, newKey())).status).toBe(404);
    expect(d1.count("ListItem")).toBe(before);
    // Refusals are not stored, so no idempotency row survives them.
    expect(d1.count("IdempotencyRecord", "family_id IN (?, ?)", FAM2, FAM3)).toBe(0);
  });
});
