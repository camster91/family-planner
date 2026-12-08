/**
 * /api/inventory/** on D1 (#263; ported from the PostgreSQL
 * inventory.integration.test.ts, retire-postgres step 3).
 *
 * Real routes, real signed sessions and the D1 migrations: feature gates,
 * the day-only expiry column (Unix ms of UTC midnight on D1), foreign keys,
 * household isolation, keyed create replay and literal search.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { GET as listGET, POST as createPOST } from "../route";
import { DELETE as itemDELETE, GET as itemGET, PATCH as itemPATCH } from "../[id]/route";
import { GET as useSoonGET } from "../use-soon/route";
import { GET as cookGET } from "../cook/route";
import { POST as recipePOST } from "../../recipes/route";

const FAM = "invint-family", FAM2 = "invint-family-2";
const PARENT = "invint-parent", TEEN = "invint-teen", CHILD = "invint-child", LEAVER = "invint-leaver", OTHER = "invint-other";
const ON = { inventory: true, meals: true };

const utcPlus = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe("inventory API on D1", () => {
  const d1 = useD1();
  const req = (as: string, body?: unknown, query: Record<string, string> = {}, headers: Record<string, string> = {}, method?: string) =>
    routeRequest("/api/inventory", { as, body, query, headers, method });
  const create = async (as: string, body: unknown) => json(await createPOST(req(as, body)));
  const list = async (as: string, query: Record<string, string> = {}) => (await json(await listGET(req(as, undefined, query)))).body;
  const recipe = async (as: string, body: unknown) => json(await recipePOST(routeRequest("/api/recipes", { as, body })));

  beforeEach(() => {
    d1.seed.household({
      id: FAM,
      features: ON,
      members: [
        { id: PARENT, role: "parent" },
        { id: TEEN, role: "teen" },
        { id: CHILD, role: "child" },
        { id: LEAVER, role: "teen" },
      ],
    });
    d1.seed.household({ id: FAM2, features: ON, members: [{ id: OTHER, role: "parent" }] });
  });

  // Folded in from the fake-Prisma isolation.test.ts.
  it("returns 401 to an unauthenticated caller on every handler, writing nothing", async () => {
    d1.insert("InventoryItem", { id: "invint-anon", family_id: FAM, name: "Tomato", amount: 3 });
    const P = params({ id: "invint-anon" });
    const anonymous = (path: string, method = "GET", body?: unknown) => routeRequest(path, { method, body });
    const before = snapshotRows(d1);
    const statuses = [
      (await listGET(anonymous("/api/inventory"))).status,
      (await createPOST(anonymous("/api/inventory", "POST", { name: "x" }))).status,
      (await itemGET(anonymous("/api/inventory/invint-anon"), P)).status,
      (await itemPATCH(anonymous("/api/inventory/invint-anon", "PATCH", { name: "x" }), P)).status,
      (await itemDELETE(anonymous("/api/inventory/invint-anon", "DELETE"), P)).status,
      (await useSoonGET(anonymous("/api/inventory/use-soon"))).status,
      (await cookGET(anonymous("/api/inventory/cook"))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("create, read, update, delete: household-scoped, date-only expiry, ingredient link by name", async () => {
    d1.insert("Ingredient", [
      { id: "invint-onion", family_id: FAM, name: "Red Onion" },
      { id: "invint-foreign-garlic", family_id: FAM2, name: "Garlic" },
    ]);

    const created = await create(TEEN, { name: " red   ONION ", amount: 2, location: "pantry", expires_on: utcPlus(1) });
    expect(created.status).toBe(201);
    const onionItem = created.body.item;
    expect(onionItem).toMatchObject({
      name: "red ONION",
      ingredient_id: "invint-onion",
      location: "pantry",
      expires_on: utcPlus(1),
      added_by: TEEN,
      expiry: { status: "soon", daysLeft: 1 },
    });
    // The day column stores the calendar day (UTC midnight), not a shifted timestamp.
    expect(d1.get<{ e: number }>('SELECT expires_on AS e FROM "InventoryItem" WHERE id = ?', onionItem.id)!.e).toBe(Date.parse(`${utcPlus(1)}T00:00:00Z`));

    // Free text: an unknown name creates no ingredient.
    expect((await create(PARENT, { name: "Garlic" })).body.item.ingredient_id).toBeNull();
    expect(d1.count("Ingredient", "family_id = ?", FAM)).toBe(1);

    // Foreign references and cross-household access.
    const bad = await create(PARENT, { name: "x", ingredient_id: "invint-foreign-garlic" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain("Garlic");
    const foreignRead = await json(await itemGET(req(OTHER), params({ id: onionItem.id })));
    const missingRead = await json(await itemGET(req(OTHER), params({ id: "invint-missing" })));
    expect(foreignRead.status).toBe(404);
    expect(foreignRead.body).toEqual(missingRead.body);
    expect((await itemPATCH(req(OTHER, { name: "mine" }, {}, {}, "PATCH"), params({ id: onionItem.id }))).status).toBe(404);
    expect((await itemDELETE(req(OTHER, undefined, {}, {}, "DELETE"), params({ id: onionItem.id }))).status).toBe(404);
    expect((await list(OTHER)).items).toEqual([]);

    // Child reads, cannot write.
    expect((await list(CHILD)).items.map((i: any) => i.name).sort()).toEqual(["Garlic", "red ONION"]);
    expect((await createPOST(req(CHILD, { name: "x" }))).status).toBe(403);
    expect((await itemDELETE(req(CHILD, undefined, {}, {}, "DELETE"), params({ id: onionItem.id }))).status).toBe(403);

    // Update: set a date (the D1 response DTO carries it as a day).
    const dated = await json(await itemPATCH(req(TEEN, { expires_on: utcPlus(3) }, {}, {}, "PATCH"), params({ id: onionItem.id })));
    expect(dated.status).toBe(200);
    expect(dated.body.item).toMatchObject({ expires_on: utcPlus(3), expiry: { daysLeft: 3 } });

    // Update: clear the date, move it; updated_at moves.
    const patched = await json(await itemPATCH(req(TEEN, { expires_on: null, location: "fridge" }, {}, {}, "PATCH"), params({ id: onionItem.id })));
    expect(patched.status).toBe(200);
    expect(patched.body.item).toMatchObject({ expires_on: null, location: "fridge", ingredient_id: "invint-onion" });
    expect(new Date(patched.body.item.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(onionItem.updated_at).getTime());

    // Deleting the ingredient keeps the item (FK SET NULL).
    d1.run('DELETE FROM "Ingredient" WHERE id = ?', "invint-onion");
    expect(d1.get<{ ingredient_id: string | null }>('SELECT ingredient_id FROM "InventoryItem" WHERE id = ?', onionItem.id)!.ingredient_id).toBeNull();

    expect((await itemDELETE(req(TEEN, undefined, {}, {}, "DELETE"), params({ id: onionItem.id }))).status).toBe(200);
    expect(d1.count("InventoryItem", "id = ?", onionItem.id)).toBe(0);
  });

  it("deleting a member keeps the items they added (added_by SET NULL)", async () => {
    const kimchi = (await create(LEAVER, { name: "Kimchi" })).body.item;
    d1.run('DELETE FROM "User" WHERE id = ?', LEAVER);
    expect(d1.get('SELECT added_by, family_id FROM "InventoryItem" WHERE id = ?', kimchi.id)).toEqual({ added_by: null, family_id: FAM });
  });

  it('use-soon and "what can I cook" read only the household, against real recipes', async () => {
    const soup = await recipe(PARENT, { title: "Tomato soup", ingredients: [{ name: "Tomatoes", amount: 6 }, { name: "Stock", amount: 1, unit: "L" }] });
    expect(soup.status).toBe(201);
    const omelette = (await recipe(PARENT, { title: "Omelette", ingredients: [{ name: "Eggs", amount: 3 }] })).body.recipe;
    await recipe(PARENT, { title: "Saffron rice", ingredients: [{ name: "Saffron", amount: 1 }] });
    // The other household has the same ingredient names and its own stock.
    await recipe(OTHER, { title: "Other soup", ingredients: [{ name: "Tomatoes", amount: 1 }] });
    await create(OTHER, { name: "Tomatoes", expires_on: utcPlus(0) });

    await create(PARENT, { name: "eggs", expires_on: utcPlus(-1) }); // expired: does not count
    await create(PARENT, { name: "Eggs", expires_on: utcPlus(10) });
    await create(PARENT, { name: "TOMATOES", expires_on: utcPlus(2) });

    const soon = (await json(await useSoonGET(req(CHILD)))).body;
    expect(soon.items.map((i: any) => [i.name, i.status, i.label])).toEqual([
      ["eggs", "expired", "Best before was yesterday"],
      ["TOMATOES", "soon", "Best before in 2 days"],
    ]);

    const res = await json(await cookGET(req(CHILD)));
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.suggestions.map((s: any) => s.title)).toEqual(["Omelette", "Tomato soup"]);
    expect(body).toMatchObject({ recipesConsidered: 3, truncated: false, inputsTruncated: false });
    expect(body.suggestions[0]).toMatchObject({ recipeId: omelette.id, coverage: 1, missing: [] });
    const stockId = soup.body.recipe.ingredients.find((i: any) => i.ingredient.name === "Stock").ingredient.id;
    expect(body.suggestions[1]).toMatchObject({ haveCount: 1, missingCount: 1, useSoonCount: 1 });
    expect(body.suggestions[1].missing).toEqual([{ ingredientId: stockId, name: "Stock" }]);
    expect(JSON.stringify(body)).not.toContain("Other soup");
  });

  it("the inventory gate (and meals for cook) is enforced from the stored family flags", async () => {
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ meals: true }), FAM);
    expect((await listGET(req(PARENT))).status).toBe(403);
    expect((await createPOST(req(PARENT, { name: "x" }))).status).toBe(403);
    expect((await useSoonGET(req(PARENT))).status).toBe(403);
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ inventory: true, meals: false }), FAM);
    expect((await cookGET(req(PARENT))).status).toBe(403);
    expect((await listGET(req(PARENT))).status).toBe(200);
  });

  it("create with an Idempotency-Key (#265) replays the stored 201 and writes one row; a different body is 422", async () => {
    const key = "invint-scan-row-0000000001";
    const body = { name: "Invint scan yogurt", amount: 4, unit: "pots", location: "fridge" };
    const keyed = (b: unknown) => createPOST(req(PARENT, b, {}, { "Idempotency-Key": key }));
    const first = await json(await keyed(body));
    expect(first.status).toBe(201);
    const replay = await keyed({ ...body });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body.item.id).toBe(first.body.item.id);
    expect(d1.count("InventoryItem", "family_id = ? AND name = ?", FAM, "Invint scan yogurt")).toBe(1);

    const reused = await json(await keyed({ ...body, amount: 5 }));
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(d1.get('SELECT family_id, action, response_status FROM "IdempotencyRecord" WHERE scope = ? AND key = ?', `user:${PARENT}`, key))
      .toEqual({ family_id: FAM, action: "inventory-item.create", response_status: 201 });
    expect(d1.count("InventoryItem", "family_id = ? AND name = ?", FAM, "Invint scan yogurt")).toBe(1);
  });

  it("search words match literally: % and _ are not wildcards", async () => {
    d1.insert("InventoryItem", [
      { id: "invint-like-1", family_id: FAM, name: "100% juice", location: "fridge" },
      { id: "invint-like-2", family_id: FAM, name: "1000 grams rice", location: "pantry" },
      { id: "invint-like-3", family_id: FAM, name: "a_b snack", location: "pantry" },
      { id: "invint-like-4", family_id: FAM, name: "axb snack", location: "pantry" },
    ]);
    const names = async (q: string) => ((await list(PARENT, { q })).items as Array<{ name: string }>).map((i) => i.name);
    expect(await names("100%")).toEqual(["100% juice"]);
    expect(await names("a_b")).toEqual(["a_b snack"]);
  });

  it("deleting the household removes its inventory (cascade)", async () => {
    await create(OTHER, { name: "Butter" });
    expect(d1.count("InventoryItem", "family_id = ?", FAM2)).toBeGreaterThan(0);
    d1.run('DELETE FROM "User" WHERE family_id = ?', FAM2);
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM2);
    expect(d1.count("InventoryItem", "family_id = ?", FAM2)).toBe(0);
  });
});
