/**
 * List item tick/edit on D1 (ported from the PostgreSQL
 * list-item-update.integration.test.ts, retire-postgres step 3).
 *
 * The Postgres suite called `updateListItem(prisma, ...)` with a row lock held
 * from a second connection. On D1 the write is `updateD1ListItem` behind PATCH
 * /api/lists/items/update: a planned write commits only while its read witness
 * still holds, so this asserts the D1 guarantees through the real route —
 * every response is its real outcome, same-state ticks write once, one of two
 * edits of one version conflicts, versions advance past the stored value, and
 * a keyed edit replays its committed response. "Last received wins" ordering
 * is a Postgres row-lock property and is not asserted for concurrent calls.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { PATCH } from "@/app/api/lists/items/update/route";

const FAM = "liuint-family", OTHER_FAM = "liuint-other-family";
const A = "liuint-user-a", B = "liuint-user-b", OTHER = "liuint-other";
const LIST = "liuint-list", ITEM = "liuint-item";
const EDIT_KEY = "44444444-4444-4444-8444-444444444444";

describe("list item update on D1", () => {
  const d1 = useD1();
  const update = async (as: string, body: Record<string, unknown>, key?: string) =>
    json(await PATCH(routeRequest("/api/lists/items/update", {
      as, method: "PATCH", body: { itemId: ITEM, ...body }, headers: key ? { "Idempotency-Key": key } : undefined,
    })));
  const item = () => d1.get<{ checked: number; checked_by: string | null; checked_at: number | null; content: string; quantity: number; updated_at: number }>(
    'SELECT checked, checked_by, checked_at, content, quantity, updated_at FROM "ListItem" WHERE id = ?', ITEM)!;

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: A, role: "parent" }, { id: B, role: "teen" }] });
    d1.seed.household({ id: OTHER_FAM, features: { lists: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("List", { id: LIST, family_id: FAM, name: "Groceries", type: "grocery", created_by: A });
    d1.insert("ListItem", { id: ITEM, list_id: LIST, content: "Milk", added_by: A, updated_at: new Date(Date.now() - 60_000) });
  });

  it("opposite updates in order: each response is its real outcome and the last one stands", async () => {
    const resA = await update(A, { checked: true });
    const resB = await update(B, { checked: false });
    expect(resA.body.item).toMatchObject({ checked: true, checked_by: A });
    expect(resB.body.item).toMatchObject({ checked: false, checked_by: null, checked_at: null });
    expect(item().checked).toBe(0);
    await update(A, { checked: true });
    expect(item()).toMatchObject({ checked: 1, checked_by: A });
  });

  it("two concurrent ticks to the same state write once and share one attribution", async () => {
    const [resA, resB] = await Promise.all([update(A, { checked: true }), update(B, { checked: true })]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const final = item();
    expect(resA.body.item).toMatchObject({ checked: true, checked_by: final.checked_by });
    expect(resB.body.item).toMatchObject({ checked: true, checked_by: final.checked_by });
    expect(new Date(resA.body.item.checked_at).getTime()).toBe(final.checked_at);
    expect(new Date(resB.body.item.checked_at).getTime()).toBe(final.checked_at);
  });

  it("many interleaved requests: every response equals its desired state and the item ends consistent", async () => {
    const wants = Array.from({ length: 6 }, (_, i) => i % 2 === 0);
    const results = await Promise.all(wants.map((checked, i) => update(i % 3 === 0 ? A : B, { checked })));
    results.forEach((r, i) => {
      expect(r.status).toBe(200);
      expect(r.body.item.checked).toBe(wants[i]);
    });
    const final = item();
    expect(final.checked_by === null).toBe(!final.checked);
  });

  it("two concurrent field edits of one version have one winner and one conflict", async () => {
    const initial = item();
    const expectedUpdatedAt = new Date(initial.updated_at).toISOString();
    const results = await Promise.all([
      update(A, { expectedUpdatedAt, content: "First edit", quantity: 2 }),
      update(B, { expectedUpdatedAt, content: "Second edit", quantity: 3 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    const conflict = results.find((r) => r.status === 409)!;
    expect(conflict.body.error.code).toBe("LIST_ITEM_CHANGED");
    const final = item();
    expect(final.content).toBe(winner.body.item.content);
    expect(final.quantity).toBe(winner.body.item.quantity);
    expect(final.updated_at).toBeGreaterThan(initial.updated_at);
  });

  it("versions advance past a stored clock ahead of the server; client timestamp is only a precondition", async () => {
    const ahead = Date.now() + 60_000;
    d1.run('UPDATE "ListItem" SET updated_at = ? WHERE id = ?', ahead, ITEM);
    const first = await update(A, { expectedUpdatedAt: new Date(ahead).toISOString(), content: "Ahead clock" });
    expect(first.status).toBe(200);
    expect(item().updated_at).toBe(ahead + 1);
    const second = await update(B, { expectedUpdatedAt: new Date(ahead + 1).toISOString(), quantity: 4 });
    expect(second.status).toBe(200);
    expect(item().updated_at).toBe(ahead + 2);
    expect((await update(A, { expectedUpdatedAt: new Date("2099-01-01").toISOString(), content: "Future clock" })).status).toBe(409);
  });

  it("an unchanged tick preserves the version, while a real tick invalidates the edit snapshot", async () => {
    const initial = item();
    await update(A, { checked: false });
    expect(item().updated_at).toBe(initial.updated_at);
    await update(B, { checked: true });
    expect((await update(A, { expectedUpdatedAt: new Date(initial.updated_at).toISOString(), content: "Stale" })).status).toBe(409);
  });

  it("commits a keyed edit receipt with the row and replays it despite a later change", async () => {
    const data = { content: "Keyed edit", expectedUpdatedAt: new Date(item().updated_at).toISOString() };
    const first = await update(A, data, EDIT_KEY);
    expect(first.status).toBe(200);
    const stored = d1.get<{ response_body: string }>('SELECT response_body FROM "IdempotencyRecord" WHERE key = ?', EDIT_KEY)!;
    expect(JSON.parse(stored.response_body)).toEqual(first.body);
    d1.run('UPDATE "ListItem" SET content = ? WHERE id = ?', "Later edit", ITEM);
    const replay = await PATCH(routeRequest("/api/lists/items/update", {
      as: A, method: "PATCH", body: { itemId: ITEM, ...data }, headers: { "Idempotency-Key": EDIT_KEY },
    }));
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(first.body);
    expect(item().content).toBe("Later edit");
  });

  it("another household cannot tick the item", async () => {
    expect((await update(OTHER, { checked: true })).status).toBe(403);
    expect(item().checked).toBe(0);
  });
});
