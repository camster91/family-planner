/**
 * Food row continuity across raw writers on D1 (ported from the PostgreSQL
 * food-planning/source-versions.integration.test.ts, retire-postgres step 3).
 *
 * D1 guarantees differ from the Postgres trigger in two places, asserted as D1
 * behaviour here:
 * - A forged food_generation / food_epoch reset is refused outright by the
 *   *_food_source_identity_guard triggers (0013/0015/0016), not silently
 *   overwritten; the row keeps its generation and epoch.
 * - The overflow case uses a real row born at the maximum epoch (the bounds
 *   triggers allow it); any later update is refused. No temp-table trigger.
 */
import { randomUUID } from "node:crypto";
import { createSqliteD1, type SqliteD1 } from "@/__tests__/helpers/d1-harness";
import {
  D1_FOOD_SOURCE_KINDS,
  d1FoodSourceStorageAvailable,
  readD1FoodSourceVersions,
  type D1FoodSourceSelection,
} from "../food-source-versions";

const family = "fx-food-version-family", other = "fx-food-version-other";
const person = "fx-food-version-parent", otherPerson = "fx-food-version-other-parent";

describe("food row continuity across raw writers on D1", () => {
  let d1: SqliteD1;
  let selected: D1FoodSourceSelection;
  const read = (sel = selected, familyId = family) => readD1FoodSourceVersions(d1.db, familyId, sel);

  beforeEach(() => {
    d1 = createSqliteD1();
    const at = new Date("2026-10-22T00:00:00Z");
    for (const [id, user] of [[family, person], [other, otherPerson]]) {
      d1.insert("Family", { id, name: `Synthetic ${id}`, invite_code: `invite-${id}`, features: { meals: true, lists: true } });
      d1.insert("User", { id: user, family_id: id, name: "Synthetic parent", email: `${user}@example.test`, role: "parent", password: "x" });
    }
    d1.insert("Ingredient", { id: "fv-ingredient", family_id: family, name: "Synthetic rice", unit: "g" });
    d1.insert("Recipe", { id: "fv-recipe", family_id: family, title: "Synthetic recipe", created_by: person });
    d1.insert("RecipeIngredient", { id: "fv-line", recipe_id: "fv-recipe", ingredient_id: "fv-ingredient", amount: 100, unit: "g" });
    d1.insert("InventoryItem", { id: "fv-stock", family_id: family, name: "Synthetic stock", ingredient_id: "fv-ingredient", amount: 100, unit: "g", added_by: person });
    d1.insert("MealPrepSession", { id: "fv-session", family_id: family, created_by: person, prepared_on: at, created_at: at });
    d1.insert("MealBatch", { id: "fv-batch", family_id: family, prep_session_id: "fv-session", name: "Synthetic dish", position: 0, total_servings: 4, reserve_storage: "fridge", recipe_id: "fv-recipe", created_at: at });
    d1.insert("FamilyMeal", { id: "fv-meal", family_id: family, created_by: person, date: at, meal_type: "dinner", recipe_name: "", recipe_id: "fv-recipe", batch_id: "fv-batch", servings: 2, created_at: at, updated_at: at });
    d1.insert("MealBatchConsumption", { id: "fv-consumption", family_id: family, batch_id: "fv-batch", meal_id: "fv-meal", servings: 1, created_by: person, consumed_at: at });
    d1.insert("List", { id: "fv-list", family_id: family, created_by: person, name: "Synthetic list", type: "grocery" });
    selected = {
      Family: [family], User: [person], Recipe: ["fv-recipe"], RecipeIngredient: ["fv-line"],
      Ingredient: ["fv-ingredient"], InventoryItem: ["fv-stock"], FamilyMeal: ["fv-meal"],
      MealPrepSession: ["fv-session"], MealBatch: ["fv-batch"], MealBatchConsumption: ["fv-consumption"], List: ["fv-list"],
    };
  });
  afterEach(() => d1.sql.close());

  it("requires all eleven source kinds and refuses forged resets on raw updates", async () => {
    expect(await d1FoodSourceStorageAvailable(d1.db)).toBe(true);
    const before = await read();
    expect(before).toHaveLength(11);
    expect(before.every((row) => row.epoch === 0 && /^[0-9a-f-]{36}$/.test(row.generation))).toBe(true);
    for (const kind of D1_FOOD_SOURCE_KINDS) {
      expect(() => d1.run(`UPDATE "${kind}" SET food_epoch = 0, food_generation = ? WHERE id = ?`, randomUUID(), selected[kind]![0]))
        .toThrow(/food source identity or epoch changed/);
    }
    expect(await read()).toEqual(before);
  });

  it("detects name-away-and-back without relying on an updated_at column", async () => {
    const before = (await read()).find((row) => row.kind === "Ingredient")!;
    d1.run('UPDATE "Ingredient" SET name = ? WHERE id = ?', "Synthetic temporary name", "fv-ingredient");
    d1.run('UPDATE "Ingredient" SET name = ? WHERE id = ?', "Synthetic rice", "fv-ingredient");
    expect((await read()).find((row) => row.kind === "Ingredient")).toEqual({ ...before, epoch: before.epoch + 2 });
  });

  it("a recreated ID does not inherit the deleted row's identity", async () => {
    const first = (await read({ Ingredient: ["fv-ingredient"] }))[0];
    d1.run('DELETE FROM "RecipeIngredient" WHERE ingredient_id = ?', "fv-ingredient");
    d1.run('UPDATE "InventoryItem" SET ingredient_id = NULL WHERE ingredient_id = ?', "fv-ingredient");
    d1.run('DELETE FROM "Ingredient" WHERE id = ?', "fv-ingredient");
    d1.insert("Ingredient", { id: "fv-ingredient", family_id: family, name: "Synthetic rice", unit: "g" });
    const recreated = (await read({ Ingredient: ["fv-ingredient"] }))[0];
    expect(recreated.generation).not.toBe(first.generation);
    expect(recreated.epoch).toBe(0);
  });

  it("does not disclose metadata for another household or a cross-family recipe ingredient", async () => {
    await expect(read({ User: [person] }, other)).rejects.toThrow();
    await expect(read({ Recipe: ["fv-missing"] })).rejects.toThrow();
    d1.insert("Ingredient", { id: "fv-foreign", family_id: other, name: "Foreign synthetic ingredient" });
    d1.insert("RecipeIngredient", { id: "fv-foreign-line", recipe_id: "fv-recipe", ingredient_id: "fv-foreign", amount: 1 });
    await expect(read({ RecipeIngredient: ["fv-foreign-line"] })).rejects.toThrow();
  });

  it("refuses overflow rather than freezing or wrapping an exhausted version", async () => {
    expect(() => d1.insert("Ingredient", { id: "fv-over", family_id: family, name: "Over", food_epoch: 2147483647 })).toThrow(/out of range/);
    d1.insert("Ingredient", { id: "fv-exhausted", family_id: family, name: "Exhausted", food_epoch: 2147483646 });
    expect(() => d1.run('UPDATE "Ingredient" SET name = ? WHERE id = ?', "Renamed", "fv-exhausted"))
      .toThrow(/food source identity or epoch changed/);
    expect(d1.get<{ name: string; food_epoch: number }>('SELECT name, food_epoch FROM "Ingredient" WHERE id = ?', "fv-exhausted"))
      .toEqual({ name: "Exhausted", food_epoch: 2147483646 });
  });
});
