/**
 * Grocery store sections (#273) on D1 (ported from the PostgreSQL
 * sections.integration.test.ts, retire-postgres step 3).
 *
 * Real routes, signed sessions and the D1 migrations: the override upsert
 * (unique (family_id, name_key)), two-household isolation, Ingredient.section,
 * List.sort_by_section, one walking-order trip per list, and the cascades.
 * The Postgres advisory lock serialising trips becomes D1's guarded batch.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { GET as itemsGET } from "../items/route";
import { PATCH as updatePATCH } from "../items/update/route";
import { PATCH as sectionPATCH } from "../items/section/route";
import { PATCH as sortPATCH } from "../section-sort/route";

const FAM = "secint-family", FAM2 = "secint-family-2";
const PARENT = "secint-parent", CHILD = "secint-child", TEEN = "secint-teen", OTHER = "secint-other";
const LIST = "secint-list", LIST2 = "secint-list-2";

describe("grocery store sections on D1", () => {
  const d1 = useD1();
  const patch = (as: string, path: string, body: unknown) => routeRequest(path, { as, body, method: "PATCH" });
  const sort = (as: string, body: unknown) => sortPATCH(patch(as, "/api/lists/section-sort", body));
  const move = (as: string, body: unknown) => sectionPATCH(patch(as, "/api/lists/items/section", body));
  const list = async (as: string, listId: string) =>
    (await json(await itemsGET(routeRequest("/api/lists/items", { as, query: { listId } })))).body;
  const row = (id: string, listId: string, content: string, extra: Record<string, unknown> = {}) =>
    d1.insert("ListItem", { id, list_id: listId, content, added_by: listId === LIST ? PARENT : OTHER, ...extra });
  const sortBySection = (id: string) => d1.get<{ s: number }>('SELECT sort_by_section AS s FROM "List" WHERE id = ?', id)!.s;
  const prefs = (familyId: string) => d1.all<{ name_key: string; section: string; updated_by: string | null }>(
    'SELECT name_key, section, updated_by FROM "GrocerySectionPreference" WHERE family_id = ?', familyId);

  beforeEach(() => {
    d1.seed.household({
      id: FAM,
      features: { lists: true },
      members: [{ id: PARENT, role: "parent" }, { id: CHILD, role: "child" }, { id: TEEN, role: "teen" }],
    });
    d1.seed.household({ id: FAM2, features: { lists: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("List", [
      { id: LIST, family_id: FAM, name: "Groceries", type: "grocery", created_by: PARENT },
      { id: LIST2, family_id: FAM2, name: "Groceries", type: "shopping", created_by: OTHER },
    ]);
  });

  // Folded in from the fake-Prisma sections.test.ts.
  it("returns 401 to an unauthenticated caller on both section routes, writing nothing", async () => {
    row("secint-anon-item", LIST, "Milk");
    const anonymous = (path: string, body: unknown) => routeRequest(path, { body, method: "PATCH" });
    const before = snapshotRows(d1);
    expect((await sectionPATCH(anonymous("/api/lists/items/section", { itemId: "secint-anon-item", section: "household" }))).status).toBe(401);
    expect((await sortPATCH(anonymous("/api/lists/section-sort", { listId: LIST, sortBySection: false }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a new list sorts by section by default; parent switches it off, a child cannot", async () => {
    expect(sortBySection(LIST)).toBe(1);
    expect((await sort(CHILD, { listId: LIST, sortBySection: false })).status).toBe(403);
    expect((await sort(PARENT, { listId: LIST, sortBySection: false })).status).toBe(200);
    expect(sortBySection(LIST)).toBe(0);
    // Another household's list: 404, untouched.
    expect((await sort(PARENT, { listId: LIST2, sortBySection: false })).status).toBe(404);
    expect(sortBySection(LIST2)).toBe(1);
  });

  it("concurrent moves of one name leave one override row; households never share it", async () => {
    row("secint-milk", LIST, "Milk");
    row("secint-milk-2", LIST, "  MILK ");
    row("secint-milk-b", LIST2, "Milk");
    const targets = ["household", "frozen", "pantry", "bakery"];
    const results = await Promise.all(
      targets.map((s, i) => move(i % 2 ? TEEN : PARENT, { itemId: i % 2 ? "secint-milk-2" : "secint-milk", section: s })),
    );
    expect(results.map((r) => r.status)).toEqual(targets.map(() => 200));
    const own = prefs(FAM);
    expect(own).toHaveLength(1);
    expect(own[0].name_key).toBe("milk");
    expect(targets).toContain(own[0].section);

    // The database enforces the key, not just the route.
    expect(() => d1.insert("GrocerySectionPreference", { id: "dup", family_id: FAM, name_key: "milk", section: "frozen", updated_at: new Date() }))
      .toThrow(/UNIQUE/);

    // Household B still gets the keyword section, then its own override.
    const b1 = await list(OTHER, LIST2);
    expect(b1.items.find((i: any) => i.id === "secint-milk-b").section).toBe("dairy_eggs");
    expect((await move(OTHER, { itemId: "secint-milk-b", section: "snacks_drinks" })).status).toBe(200);
    const a = await list(CHILD, LIST);
    expect(a.items.find((i: any) => i.id === "secint-milk").section).toBe(own[0].section);
    expect(d1.count("GrocerySectionPreference", "name_key = 'milk'")).toBe(2);

    // A foreign item id is a 404 and writes nothing.
    const before = prefs(FAM2);
    expect((await move(PARENT, { itemId: "secint-milk-b", section: "household" })).status).toBe(404);
    expect(prefs(FAM2)).toEqual(before);

    // Clearing deletes the row.
    await move(PARENT, { itemId: "secint-milk", section: null });
    expect(prefs(FAM)).toHaveLength(0);
  });

  it("a linked row sets Ingredient.section, which resolves rows with other text", async () => {
    d1.insert("Ingredient", { id: "secint-tomato", family_id: FAM, name: "Tomatoes" });
    row("secint-tom", LIST, "Tomatoes", { ingredient_id: "secint-tomato" });
    row("secint-roma", LIST, "Roma", { ingredient_id: "secint-tomato" });
    // Children can only tick and add; a teen moves it.
    expect((await move(CHILD, { itemId: "secint-tom", section: "pantry" })).status).toBe(403);
    const res = await move(TEEN, { itemId: "secint-tom", section: "pantry" });
    expect((await json(res)).body).toMatchObject({ sections: { "secint-tom": "pantry", "secint-roma": "pantry" } });
    expect(d1.get<{ section: string }>('SELECT section FROM "Ingredient" WHERE id = ?', "secint-tomato")!.section).toBe("pantry");
    d1.run('DELETE FROM "GrocerySectionPreference" WHERE family_id = ?', FAM);
    const body = await list(CHILD, LIST);
    expect(body.items.find((i: any) => i.id === "secint-roma").section).toBe("pantry");
  });

  it("parallel ticks on one list make one trip holding each section once", async () => {
    const names = ["Bananas", "Dish soap", "Bread", "Apples", "Shampoo", "Frozen peas", "Rice", "Cheese"];
    names.forEach((n, i) => row(`secint-tick-${i}`, LIST, n));
    const res = await Promise.all(
      names.map((_, i) => updatePATCH(patch(i % 2 ? CHILD : PARENT, "/api/lists/items/update", { itemId: `secint-tick-${i}`, checked: true }))),
    );
    expect(res.map((r) => r.status)).toEqual(names.map(() => 200));
    const trips = d1.all<{ sections: string }>('SELECT sections FROM "GroceryShoppingSession" WHERE family_id = ?', FAM);
    expect(trips).toHaveLength(1);
    expect([...JSON.parse(trips[0].sections)].sort()).toEqual(
      ["bakery", "dairy_eggs", "frozen", "household", "pantry", "personal_care", "produce"].sort(),
    );
    expect(d1.count("GroceryShoppingSession", "family_id = ?", FAM2)).toBe(0);
  });

  it("cascades: deleting a member keeps the household choice; deleting the list or household removes its data", async () => {
    row("secint-soap", LIST, "Hand soap");
    expect((await move(TEEN, { itemId: "secint-soap", section: "household" })).status).toBe(200);
    expect((await updatePATCH(patch(PARENT, "/api/lists/items/update", { itemId: "secint-soap", checked: true }))).status).toBe(200);
    d1.run('DELETE FROM "User" WHERE id = ?', TEEN);
    const pref = prefs(FAM).find((p) => p.name_key === "hand soap")!;
    expect(pref.updated_by).toBeNull();

    expect(d1.count("GroceryShoppingSession", "family_id = ?", FAM)).toBe(1);
    d1.run('DELETE FROM "List" WHERE id = ?', LIST);
    expect(d1.count("GroceryShoppingSession", "family_id = ?", FAM)).toBe(0);
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM);
    expect(d1.count("GrocerySectionPreference", "family_id = ?", FAM)).toBe(0);
  });
});
