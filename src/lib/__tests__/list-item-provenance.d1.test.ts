/**
 * ADR-0007 list item fields (#251) on D1 (ported from the PostgreSQL
 * list-item-provenance.integration.test.ts, retire-postgres step 3).
 *
 * Unticking a recipe-added row whose (list, ingredient, source) already has
 * another open row answers 409 DUPLICATE_OPEN_ITEM with the row unchanged (D1
 * also carries the partial unique index ListItem_open_recipe_source_key, from
 * 0012_list_guards.sql); a foreign ingredient id is refused. Driven through
 * PATCH /api/lists/items/update. The child may only tick, so the field edits
 * that the Postgres suite made as the child are made by a parent here.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { PATCH } from "@/app/api/lists/items/update/route";

const FAM = "lipint-family", FAM2 = "lipint-family-2";
const CHILD = "lipint-user", PARENT = "lipint-parent", USER2 = "lipint-user-2";
const LIST = "lipint-list", ING = "lipint-ingredient", ING2 = "lipint-ingredient-foreign";
const OPEN = "lipint-open", DONE = "lipint-done";

describe("list item provenance on D1", () => {
  const d1 = useD1();
  const update = async (as: string, body: Record<string, unknown>) =>
    json(await PATCH(routeRequest("/api/lists/items/update", { as, method: "PATCH", body })));
  const row = (id: string) => d1.get<Record<string, unknown>>('SELECT * FROM "ListItem" WHERE id = ?', id)!;

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: CHILD, role: "child" }, { id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { lists: true }, members: [{ id: USER2, role: "parent" }] });
    d1.insert("Ingredient", [
      { id: ING, family_id: FAM, name: "Onion" },
      { id: ING2, family_id: FAM2, name: "Garlic" },
    ]);
    d1.insert("List", { id: LIST, family_id: FAM, name: "Groceries", type: "grocery", created_by: CHILD });
    const base = { list_id: LIST, content: "Onion", added_by: CHILD, ingredient_id: ING, source: "recipe", source_key: "recipe:r1" };
    d1.insert("ListItem", [
      { ...base, id: OPEN },
      { ...base, id: DONE, checked: true, checked_by: CHILD, checked_at: new Date() },
    ]);
  });

  it("refuses to reopen a duplicate open recipe row with 409 DUPLICATE_OPEN_ITEM and leaves it ticked", async () => {
    const res = await update(CHILD, { itemId: DONE, checked: false });
    expect(res).toEqual({
      status: 409,
      body: { error: { code: "DUPLICATE_OPEN_ITEM", message: "This item is already on the list and not yet ticked.", retryable: false } },
    });
    expect(row(DONE)).toMatchObject({ checked: 1, checked_by: CHILD });

    // Other edits of the same ticked row still work.
    const ok = await update(PARENT, { itemId: DONE, amount: 2, unit: "kg" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ item: { amount: 2, unit: "kg", checked: true } });

    // The database enforces it too.
    expect(() => d1.run('UPDATE "ListItem" SET checked = 0 WHERE id = ?', DONE)).toThrow(/UNIQUE/);
  });

  it("refuses another household ingredient and accepts its own", async () => {
    expect(await update(PARENT, { itemId: OPEN, ingredient_id: ING2 })).toEqual({ status: 400, body: { error: "Ingredient not found" } });
    expect(row(OPEN).ingredient_id).toBe(ING);
    expect((await update(PARENT, { itemId: OPEN, ingredient_id: null })).status).toBe(200);
    expect(row(OPEN).ingredient_id).toBeNull();
    expect((await update(PARENT, { itemId: OPEN, ingredient_id: ING })).status).toBe(200);
    expect(row(OPEN).ingredient_id).toBe(ING);
  });

  it("another household cannot edit the row", async () => {
    expect((await update(USER2, { itemId: OPEN, content: "Leek" })).status).toBe(403);
    expect(row(OPEN).content).toBe("Onion");
  });
});
