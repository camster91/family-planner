/**
 * Inventory consume / discard / undo on D1 (#158/#121; ported from the
 * PostgreSQL adjustments.integration.test.ts, retire-postgres step 3).
 *
 * Real routes, signed sessions and the D1 migrations. On D1 an adjustment,
 * the item change and the completed receipt are one batch, so the Postgres
 * "lost response store" case cannot happen; what remains is asserted:
 * replay, request_id stamping, the unique backstop, isolation, roles,
 * concurrent finishers, and the cascades.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { GET as listGET, POST as createPOST } from "../route";
import { DELETE as itemDELETE, GET as itemGET, PATCH as itemPATCH } from "../[id]/route";
import { POST as consumePOST } from "../[id]/consume/route";
import { POST as discardPOST } from "../[id]/discard/route";
import { POST as undoPOST } from "../adjustments/[id]/undo/route";
import { GET as historyGET } from "../adjustments/route";
import { GET as useSoonGET } from "../use-soon/route";

const FAM = "invadj-family", FAM2 = "invadj-family-2";
const PARENT = "invadj-parent", TEEN = "invadj-teen", CHILD = "invadj-child", OTHER = "invadj-other";
const ON = { inventory: true };

const utcPlus = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const key = (n: number) => `invadj-key-${String(n).padStart(12, "0")}`;

describe("inventory consume / discard / undo on D1", () => {
  const d1 = useD1();
  const req = (as: string, body?: unknown, options: { query?: Record<string, string>; key?: string; method?: string } = {}) =>
    routeRequest("/api/inventory", {
      as,
      body,
      query: options.query,
      method: options.method ?? "POST",
      headers: options.key ? { "Idempotency-Key": options.key } : undefined,
    });
  const P = (id: string) => params({ id });
  const newItem = async (as: string, body: Record<string, unknown>) => {
    const res = await json(await createPOST(req(as, body)));
    expect(res.status).toBe(201);
    return res.body.item;
  };
  const consume = (as: string, id: string, body: unknown = {}, k?: string) => consumePOST(req(as, body, { key: k }), P(id));
  const discard = (as: string, id: string) => discardPOST(req(as), P(id));
  const undo = (as: string, id: string) => undoPOST(req(as), P(id));
  const body = async (r: Response) => (await json(r)).body;

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: ON, members: [{ id: PARENT, role: "parent" }, { id: TEEN, role: "teen" }, { id: CHILD, role: "child" }] });
    d1.seed.household({ id: FAM2, features: ON, members: [{ id: OTHER, role: "parent" }] });
  });

  // Folded in from the fake-Prisma adjustments.test.ts.
  it("401 without a session on every consume/discard/undo/history handler, writing nothing", async () => {
    const item = await newItem(PARENT, { name: "Milk", amount: 2 });
    expect((await consume(PARENT, item.id, { amount: 1 })).status).toBe(200);
    const adjustment = d1.get<{ id: string }>('SELECT id FROM "InventoryAdjustment" WHERE item_id = ?', item.id)!;
    const anonymous = (path: string, method = "POST") => routeRequest(path, { method });
    const before = snapshotRows(d1);
    const statuses = [
      (await consumePOST(anonymous(`/api/inventory/${item.id}/consume`), P(item.id))).status,
      (await discardPOST(anonymous(`/api/inventory/${item.id}/discard`), P(item.id))).status,
      (await undoPOST(anonymous(`/api/inventory/adjustments/${adjustment.id}/undo`), P(adjustment.id))).status,
      (await historyGET(anonymous("/api/inventory/adjustments", "GET"))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a row written without the #158 columns reads as an active best-before item", async () => {
    d1.run('INSERT INTO "InventoryItem" (id, family_id, name, location, expires_on) VALUES (?, ?, ?, ?, ?)',
      "invadj-legacy", FAM, "Legacy jam", "pantry", Date.parse(`${utcPlus(-1)}T00:00:00Z`));
    expect(d1.get('SELECT date_kind, status, category, purchased_on, opened_on, finished_at FROM "InventoryItem" WHERE id = ?', "invadj-legacy"))
      .toEqual({ date_kind: "best_before", status: "active", category: null, purchased_on: null, opened_on: null, finished_at: null });
    const res = await body(await itemGET(req(CHILD, undefined, { method: "GET" }), P("invadj-legacy")));
    expect(res.item.expiry).toEqual({ status: "expired", daysLeft: -1 });
  });

  it("consume part, consume the rest, undo, discard: state, history and use-soon stay consistent", async () => {
    const milk = await newItem(TEEN, { name: "Invadj milk", amount: 2, unit: "L", expires_on: utcPlus(1), date_kind: "use_by", category: "dairy_eggs", opened_on: utcPlus(-1) });
    expect(milk).toMatchObject({ date_kind: "use_by", category: "dairy_eggs", opened_on: utcPlus(-1), status: "active" });
    expect(d1.get<{ o: number }>('SELECT opened_on AS o FROM "InventoryItem" WHERE id = ?', milk.id)!.o).toBe(Date.parse(`${utcPlus(-1)}T00:00:00Z`));

    const part = await consume(TEEN, milk.id, { amount: 0.5 });
    expect(part.status).toBe(200);
    const partBody = await body(part);
    expect(partBody.item).toMatchObject({ status: "active", amount: 1.5 });
    const soon1 = await body(await useSoonGET(req(CHILD, undefined, { method: "GET" })));
    expect(soon1.items.map((i: any) => [i.name, i.label])).toEqual([["Invadj milk", "Use by tomorrow"]]);

    const rest = await body(await consume(PARENT, milk.id));
    expect(rest.item).toMatchObject({ status: "consumed", amount: 1.5 });
    expect(rest.item.finished_at).toEqual(expect.any(String));
    expect((await body(await listGET(req(CHILD, undefined, { method: "GET" })))).items.map((i: any) => i.id)).not.toContain(milk.id);
    expect((await body(await useSoonGET(req(CHILD, undefined, { method: "GET" })))).items).toEqual([]);

    // Only the latest change can be undone.
    const older = await undo(PARENT, partBody.adjustment.id);
    expect(older.status).toBe(409);
    expect((await body(older)).error.code).toBe("INVENTORY_UNDO_CONFLICT");
    const undone = await body(await undo(TEEN, rest.adjustment.id));
    expect(undone.item).toMatchObject({ status: "active", amount: 1.5, finished_at: null });

    expect((await body(await discard(PARENT, milk.id))).item.status).toBe("discarded");

    const rows = d1.all<Record<string, unknown>>('SELECT * FROM "InventoryAdjustment" WHERE item_id = ? ORDER BY created_at, rowid', milk.id);
    expect(rows.map((r) => [r.kind, r.status_after, r.amount_delta, r.actor_id, r.undone_at !== null])).toEqual([
      ["consume", "active", -0.5, TEEN, false],
      ["consume", "consumed", -1.5, PARENT, true],
      ["discard", "discarded", -1.5, PARENT, false],
    ]);
    expect(rows[1].undone_by).toBe(TEEN);
    expect(new Set(rows.map((r) => r.family_id))).toEqual(new Set([FAM]));

    const history = await body(await historyGET(req(CHILD, undefined, { query: { itemId: milk.id }, method: "GET" })));
    expect(history.adjustments.map((a: any) => a.kind)).toEqual(["discard", "consume", "consume"]);
    expect(history.adjustments[0]).toMatchObject({ item_name: "Invadj milk", item_status: "discarded" });
    expect(JSON.stringify(history)).not.toContain(FAM);
  });

  it("two households and roles: foreign ids answer like missing ones; a child is 403; nothing is written", async () => {
    const theirs = await newItem(OTHER, { name: "Invadj other bread", amount: 1 });
    const theirAdj = await body(await consume(OTHER, theirs.id));
    const before = d1.count("InventoryAdjustment");

    const foreign = await json(await consume(PARENT, theirs.id));
    const missing = await json(await consume(PARENT, "invadj-missing"));
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect((await discard(TEEN, theirs.id)).status).toBe(404);
    const foreignUndo = await json(await undo(PARENT, theirAdj.adjustment.id));
    expect(foreignUndo.status).toBe(404);
    expect(foreignUndo.body.error.code).toBe("INVENTORY_ADJUSTMENT_NOT_FOUND");
    const mine = await newItem(PARENT, { name: "Invadj child test" });
    expect((await consume(CHILD, mine.id)).status).toBe(403);
    expect((await discard(CHILD, mine.id)).status).toBe(403);
    expect((await undo(CHILD, theirAdj.adjustment.id)).status).toBe(403);
    expect(d1.count("InventoryAdjustment")).toBe(before);
    expect(d1.get<{ status: string }>('SELECT status FROM "InventoryItem" WHERE id = ?', theirs.id)!.status).toBe("consumed");
    const ownHistory = await body(await historyGET(req(PARENT, undefined, { method: "GET" })));
    expect(ownHistory.adjustments.map((a: any) => a.item_id)).not.toContain(theirs.id);
  });

  it("retries with the same Idempotency-Key replay: one adjustment, one state change, request_id stamped", async () => {
    const eggs = await newItem(PARENT, { name: "Invadj eggs", amount: 12 });
    const k = key(1);
    const results = await Promise.all([consume(PARENT, eggs.id, { amount: 2 }, k), consume(PARENT, eggs.id, { amount: 2 }, k)]);
    expect(results.map((r) => r.status)).toContain(200);
    for (const r of results) expect([200, 409]).toContain(r.status);
    const again = await consume(PARENT, eggs.id, { amount: 2 }, k);
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotency-Replayed")).toBe("true");
    const adj = d1.all<{ request_id: string }>('SELECT request_id FROM "InventoryAdjustment" WHERE item_id = ?', eggs.id);
    expect(adj).toHaveLength(1);
    expect(d1.get<{ amount: number }>('SELECT amount FROM "InventoryItem" WHERE id = ?', eggs.id)!.amount).toBe(10);
    const record = d1.get<{ id: string; family_id: string; action: string; response_status: number }>(
      'SELECT id, family_id, action, response_status FROM "IdempotencyRecord" WHERE scope = ? AND key = ?', `user:${PARENT}`, k)!;
    expect(record).toMatchObject({ family_id: FAM, action: "inventory-item.consume", response_status: 200 });
    expect(adj[0].request_id).toBe(record.id);

    // The unique index is the backstop.
    expect(() => d1.insert("InventoryAdjustment", {
      id: "invadj-dup", family_id: FAM, item_id: eggs.id, kind: "consume", status_before: "active", status_after: "active",
      request_id: record.id, item_version: new Date(),
    })).toThrow(/UNIQUE/);

    // PATCH and DELETE replay too.
    const pk = key(2);
    expect((await itemPATCH(req(PARENT, { location: "pantry" }, { key: pk, method: "PATCH" }), P(eggs.id))).status).toBe(200);
    const p2 = await itemPATCH(req(PARENT, { location: "pantry" }, { key: pk, method: "PATCH" }), P(eggs.id));
    expect(p2.headers.get("Idempotency-Replayed")).toBe("true");
    const dk = key(3);
    expect((await itemDELETE(req(PARENT, undefined, { key: dk, method: "DELETE" }), P(eggs.id))).status).toBe(200);
    const d2 = await itemDELETE(req(PARENT, undefined, { key: dk, method: "DELETE" }), P(eggs.id));
    expect(d2.status).toBe(200);
    expect(d2.headers.get("Idempotency-Replayed")).toBe("true");
    // Deleting the item removed its history (FK cascade).
    expect(d1.count("InventoryAdjustment", "item_id = ?", eggs.id)).toBe(0);
  });

  it("a keyed DELETE commits its receipt with the delete; a delete that finds nothing leaves the key retryable", async () => {
    const jam = await newItem(PARENT, { name: "Invadj jam" });
    const dk = key(9);
    expect((await itemDELETE(req(PARENT, undefined, { key: dk, method: "DELETE" }), P(jam.id))).status).toBe(200);
    expect(d1.count("InventoryItem", "id = ?", jam.id)).toBe(0);
    const record = d1.get<{ response_status: number; response_body: string }>(
      'SELECT response_status, response_body FROM "IdempotencyRecord" WHERE scope = ? AND key = ?', `user:${PARENT}`, dk)!;
    expect(record.response_status).toBe(200);
    expect(JSON.parse(record.response_body)).toEqual({ success: true });
    const retry = await itemDELETE(req(PARENT, undefined, { key: dk, method: "DELETE" }), P(jam.id));
    expect(retry.status).toBe(200);
    expect(retry.headers.get("Idempotency-Replayed")).toBe("true");

    const dk2 = key(10);
    expect((await itemDELETE(req(PARENT, undefined, { key: dk2, method: "DELETE" }), P(jam.id))).status).toBe(404);
    expect(d1.count("IdempotencyRecord", "scope = ? AND key = ?", `user:${PARENT}`, dk2)).toBe(0);
  });

  it("concurrent consume and discard of the same item without keys: never both finish it", async () => {
    const bread = await newItem(TEEN, { name: "Invadj bread" });
    const results = await Promise.all([consume(TEEN, bread.id), discard(PARENT, bread.id)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);
    expect(d1.count("InventoryAdjustment", "item_id = ? AND status_after <> 'active'", bread.id)).toBe(1);
  });

  it("deleting a member keeps the history (actor SET NULL); deleting the household removes it (cascade)", async () => {
    const leaver = "invadj-leaver";
    d1.seed.user({ id: leaver, role: "teen", family_id: FAM2 });
    const soup = await newItem(leaver, { name: "Invadj soup" });
    expect((await discard(leaver, soup.id)).status).toBe(200);
    d1.run('DELETE FROM "User" WHERE id = ?', leaver);
    expect(d1.get<{ actor_id: string | null }>('SELECT actor_id FROM "InventoryAdjustment" WHERE item_id = ?', soup.id)!.actor_id).toBeNull();
    expect(d1.count("InventoryAdjustment", "family_id = ?", FAM2)).toBeGreaterThan(0);
    d1.run('DELETE FROM "IdempotencyRecord" WHERE family_id = ?', FAM2);
    d1.run('DELETE FROM "User" WHERE family_id = ?', FAM2);
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM2);
    expect(d1.count("InventoryAdjustment", "family_id = ?", FAM2)).toBe(0);
    expect(d1.count("InventoryItem", "family_id = ?", FAM2)).toBe(0);
  });
});
