/**
 * Keyed personal list creates on D1 (ported from the PostgreSQL
 * create-idempotency.integration.test.ts, retire-postgres step 3).
 *
 * Real routes, real signed sessions, real D1 migrations on node:sqlite. On D1
 * the item, its section and the completed receipt are one batch guarded by
 * read witnesses, so the Postgres row-lock cases become: concurrent duplicates
 * converge, a changed list type is rechecked, a failed batch leaves nothing,
 * and a stale in-progress receipt is taken over exactly once.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { IDEMPOTENCY_LOCK_TIMEOUT_MS, IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { POST } from "../items/create/route";
import { POST as groceryPOST } from "../items/grocery-add/route";

const FAM = "pcint-family", OTHER = "pcint-other-family";
const A = "pcint-parent", B = "pcint-teen", C = "pcint-other";
const LIST = "pcint-list", FOREIGN_LIST = "pcint-foreign-list";
const KEY = "33333333-3333-4333-8333-333333333333";
const BODY = { listId: LIST, content: "Milk", quantity: 1 };

describe("personal list create on D1", () => {
  const d1 = useD1();
  const request = (as: string | null, body: unknown = BODY, key: string | null = KEY) =>
    routeRequest("/api/lists/items/create", { as, body, headers: key ? { "Idempotency-Key": key } : undefined });
  const items = (listId = LIST, where = "1=1", ...p: unknown[]) => d1.count("ListItem", `list_id = ? AND ${where}`, listId, ...p);

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: A, role: "parent" }, { id: B, role: "teen" }] });
    d1.seed.household({ id: OTHER, features: { lists: true }, members: [{ id: C, role: "parent" }] });
    d1.insert("List", [
      { id: LIST, family_id: FAM, name: "Groceries", type: "grocery", created_by: A },
      { id: FOREIGN_LIST, family_id: OTHER, name: "Other groceries", type: "grocery", created_by: C },
    ]);
    d1.insert("Ingredient", { id: "pcint-foreign-ingredient", name: "Other", family_id: OTHER });
  });

  it("strict grocery creates converge under concurrent replay and do not resurrect a deleted item", async () => {
    const body = { listId: LIST, content: "Queued grocery" };
    const send = () => groceryPOST(routeRequest("/api/lists/items/grocery-add", { as: A, body, headers: { "Idempotency-Key": KEY } }));
    const responses = await Promise.all(Array.from({ length: 4 }, send));
    expect(responses.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    const replay = await send();
    expect(replay.status).toBe(200);
    const first = (await json(replay)).body;
    expect(items()).toBe(1);
    d1.run('DELETE FROM "ListItem" WHERE id = ?', first.item.id);
    const deletedReplay = await send();
    expect(deletedReplay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(deletedReplay)).body).toEqual(first);
    expect(items()).toBe(0);
  });

  it("grocery type is rechecked: a list changed away from grocery refuses the strict add", async () => {
    d1.run('UPDATE "List" SET type = ? WHERE id = ?', "todo", LIST);
    const response = await groceryPOST(
      routeRequest("/api/lists/items/grocery-add", { as: A, body: { listId: LIST, content: "Stale grocery add" }, headers: { "Idempotency-Key": KEY } }),
    );
    expect(response.status).toBe(404);
    expect(items()).toBe(0);
    expect(d1.count("IdempotencyRecord", "key = ?", KEY)).toBe(0);
  });

  it("four concurrent duplicates create one row and replay its exact response", async () => {
    const responses = await Promise.all(Array.from({ length: 4 }, () => POST(request(A))));
    expect(responses.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(items()).toBe(1);
    const first = responses.find((r) => r.status === 200)!;
    const replay = await POST(request(A));
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual((await json(first)).body);
    const receipt = d1.get<{ id: string; response_status: number }>(
      'SELECT id, response_status FROM "IdempotencyRecord" WHERE scope = ? AND key = ?', `user:${A}`, KEY)!;
    expect(receipt.response_status).toBe(200);
    expect(d1.get<{ source_request_id: string }>('SELECT source_request_id FROM "ListItem" WHERE list_id = ?', LIST)!.source_request_id).toBe(receipt.id);
  });

  it("different user scopes and distinct deliberate keys make distinct attributed adds", async () => {
    await POST(request(A));
    await POST(request(B));
    await POST(request(A, BODY, KEY + "-second"));
    await POST(request(C, { ...BODY, listId: FOREIGN_LIST }));
    expect(items(LIST, "added_by = ?", A)).toBe(2);
    expect(items(LIST, "added_by = ?", B)).toBe(1);
    expect(items(FOREIGN_LIST, "added_by = ?", C)).toBe(1);
  });

  it("refuses key reuse and invalid/foreign requests without extra rows", async () => {
    await POST(request(A));
    expect((await POST(request(A, { ...BODY, content: "Rice" }))).status).toBe(422);
    expect((await POST(request(C))).status).toBe(403);
    expect((await POST(request(null))).status).toBe(401);
    expect((await POST(request(A, { ...BODY, ingredient_id: "pcint-foreign-ingredient" }, KEY + "-foreign"))).status).toBe(400);
    expect(items()).toBe(1);
  });

  it("no-header clients keep distinct adds and their previous 200 response", async () => {
    expect((await POST(request(A, BODY, null))).status).toBe(200);
    expect((await POST(request(A, BODY, null))).status).toBe(200);
    expect(items()).toBe(2);
    expect(d1.count("IdempotencyRecord", "family_id = ?", FAM)).toBe(0);
  });

  it("deleted items are not resurrected by replay of their original add", async () => {
    const response = (await json(await POST(request(A)))).body;
    d1.run('DELETE FROM "ListItem" WHERE id = ?', response.item.id);
    const replay = await POST(request(A));
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(response);
    expect(items()).toBe(0);
  });

  it("a failed receipt write rolls the item back in the same batch; retry creates once", async () => {
    // D1 equivalent of the Postgres completion-store fault: the receipt insert
    // is part of the item's batch, so failing it must leave no item behind.
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'completion unavailable'); END`);
    expect((await POST(request(A))).status).toBe(500);
    expect(items()).toBe(0);
    expect(d1.count("IdempotencyRecord", "key = ?", KEY)).toBe(0);
    d1.sql.exec("DROP TRIGGER fail_receipt");
    expect((await POST(request(A))).status).toBe(200);
    expect(items()).toBe(1);
  });

  it("an in-progress receipt refuses, and a stale one is taken over exactly once", async () => {
    const receipt = (createdAt: Date) => ({
      id: "pcint-stale-receipt",
      scope: `user:${A}`,
      key: KEY,
      family_id: FAM,
      user_id: A,
      action: "list-item.add",
      request_hash: hashIdempotentRequest("list-item.add", BODY),
      created_at: createdAt,
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    });
    d1.insert("IdempotencyRecord", receipt(new Date()));
    const busy = await POST(request(A));
    expect(busy.status).toBe(409);
    expect((await json(busy)).body.error.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    expect(items()).toBe(0);

    d1.run('UPDATE "IdempotencyRecord" SET created_at = ? WHERE id = ?', Date.now() - IDEMPOTENCY_LOCK_TIMEOUT_MS - 1, "pcint-stale-receipt");
    const responses = await Promise.all([POST(request(A)), POST(request(A))]);
    expect(responses.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    const replay = await POST(request(A));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(items()).toBe(1);
  });
});
