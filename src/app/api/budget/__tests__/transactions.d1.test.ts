/**
 * Budget transaction idempotency on D1 (ported from the PostgreSQL
 * transactions.integration.test.ts, retire-postgres step 3).
 *
 * Real route handlers, real signed sessions checked against the D1 User row
 * and the real D1 migrations: unkeyed CRUD writes no receipt, keyed creates
 * replay once and refuse changed bodies, same-key creates converge, an
 * in-progress receipt answers 409, update/delete replay after the row is
 * gone, foreign categories and rows are refused (and a refused create frees
 * the key), and replays re-check the live parent role and feature flag.
 * D1 difference: foreign categories/rows answer 404, not Postgres' 403.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { POST } from "../transactions/route";
import { DELETE, PATCH } from "../transactions/[id]/route";

const FAMILY = "budget-tx-int-family";
const OTHER_FAMILY = "budget-tx-int-other-family";
const PARENT = "budget-tx-int-parent";
const TEEN = "budget-tx-int-teen";
const OTHER_PARENT = "budget-tx-int-other-parent";
const CATEGORY = "budget-tx-int-category";
const OTHER_CATEGORY = "budget-tx-int-other-category";

const BASE_BODY = {
  amount: 42.5,
  type: "expense" as const,
  category_id: CATEGORY,
  description: "Route integration groceries",
  notes: "synthetic",
  date: "2026-10-18",
  is_recurring: false,
};

describe("Budget transaction routes on D1", () => {
  const d1 = useD1();

  const request = (userId: string, body?: unknown, key?: string, method?: string) =>
    routeRequest("/api/budget/transactions", {
      as: userId,
      body,
      method: method ?? (body === undefined ? "DELETE" : undefined),
      headers: key ? { "Idempotency-Key": key } : undefined,
    });
  const patch = (userId: string, id: string, body: unknown, key?: string) => PATCH(request(userId, body, key, "PATCH"), params({ id }));
  const del = (userId: string, id: string, key?: string) => DELETE(request(userId, undefined, key), params({ id }));
  const txCount = (familyId = FAMILY) => d1.count("Transaction", "family_id = ?", familyId);
  const addTransaction = (id: string, familyId: string, userId: string, categoryId: string, amount: number, description: string) =>
    d1.insert("Transaction", { id, family_id: familyId, user_id: userId, amount, type: "expense", category_id: categoryId, description, date: new Date("2026-10-18T00:00:00.000Z") });

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY,
      name: "Budget transaction integration household",
      features: { budget: true },
      members: [
        { id: PARENT, role: "parent", name: "Budget transaction parent" },
        { id: TEEN, role: "teen", name: "Budget transaction teen" },
      ],
    });
    d1.seed.household({ id: OTHER_FAMILY, features: { budget: true }, members: [{ id: OTHER_PARENT, role: "parent" }] });
    d1.insert("BudgetCategory", [
      { id: CATEGORY, family_id: FAMILY, name: "Integration groceries", type: "expense", created_by: PARENT },
      { id: OTHER_CATEGORY, family_id: OTHER_FAMILY, name: "Other groceries", type: "expense", created_by: OTHER_PARENT },
    ]);
  });

  it("does CRUD with no key and does not create a receipt", async () => {
    const created = await POST(request(PARENT, BASE_BODY));
    expect(created.status).toBe(201);
    const transactionId = (await json(created)).body.transaction.id;
    const updated = await patch(PARENT, transactionId, { amount: 43.75 });
    expect(updated.status).toBe(200);
    expect((await json(updated)).body.transaction.amount).toBe(43.75);
    const deleted = await del(PARENT, transactionId);
    expect(deleted.status).toBe(200);
    expect(d1.count("Transaction", "id = ?", transactionId)).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ?", FAMILY)).toBe(0);
  });

  it("replays a keyed create exactly once and rejects changed bodies", async () => {
    const key = "budget-create-replay-20261018";
    const first = await POST(request(PARENT, BASE_BODY, key));
    expect(first.status).toBe(201);
    const firstBody = (await json(first)).body;
    const replay = await POST(request(PARENT, BASE_BODY, key));
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(firstBody);
    expect(txCount()).toBe(1);

    const changed = await POST(request(PARENT, { ...BASE_BODY, amount: 44 }, key));
    expect(changed.status).toBe(422);
    expect((await json(changed)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(txCount()).toBe(1);
  });

  it("converges overlapping same-key creates to one row and one receipt", async () => {
    const key = "budget-create-concurrent-20261018";
    const responses = await Promise.all([POST(request(PARENT, BASE_BODY, key)), POST(request(PARENT, BASE_BODY, key))]);
    expect(responses.every(({ status }) => status === 201 || status === 409)).toBe(true);
    const winner = responses.find((r) => r.status === 201 && r.headers.get("Idempotency-Replayed") !== "true");
    expect(winner).toBeDefined();
    const winnerBody = (await json(winner!)).body;
    const retry = await POST(request(PARENT, BASE_BODY, key));
    expect(retry.status).toBe(201);
    expect((await json(retry)).body).toEqual(winnerBody);
    expect(txCount()).toBe(1);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND scope = ? AND key = ? AND response_status = 201", FAMILY, `user:${PARENT}`, key)).toBe(1);
  });

  it("returns the in-progress response without writing a transaction", async () => {
    const key = "budget-create-in-progress-20261018";
    d1.insert("IdempotencyRecord", {
      id: "budget-receipt-in-progress",
      scope: `user:${PARENT}`,
      key,
      family_id: FAMILY,
      user_id: PARENT,
      action: "budget.transaction.create",
      request_hash: hashIdempotentRequest("budget.transaction.create", BASE_BODY),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    });
    const response = await POST(request(PARENT, BASE_BODY, key));
    expect(response.status).toBe(409);
    expect((await json(response)).body.error).toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS", retryable: true });
    expect(txCount()).toBe(0);
  });

  it("replays keyed update and delete after the row is gone", async () => {
    addTransaction("budget-replay-target", FAMILY, PARENT, CATEGORY, 12, "Replay target");
    const updateKey = "budget-update-replay-20261018";
    const updateBody = { description: "Updated replay" };
    const firstUpdate = await patch(PARENT, "budget-replay-target", updateBody, updateKey);
    expect(firstUpdate.status).toBe(200);
    const firstUpdateBody = (await json(firstUpdate)).body;
    const updateReplay = await patch(PARENT, "budget-replay-target", updateBody, updateKey);
    expect(updateReplay.status).toBe(200);
    expect(updateReplay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(updateReplay)).body).toEqual(firstUpdateBody);
    expect((await patch(PARENT, "budget-replay-target", { description: "Different replay" }, updateKey)).status).toBe(422);

    const deleteKey = "budget-delete-replay-20261018";
    const firstDelete = await del(PARENT, "budget-replay-target", deleteKey);
    expect(firstDelete.status).toBe(200);
    const firstDeleteBody = (await json(firstDelete)).body;
    expect(d1.count("Transaction", "id = ?", "budget-replay-target")).toBe(0);
    const deleteReplay = await del(PARENT, "budget-replay-target", deleteKey);
    expect(deleteReplay.status).toBe(200);
    expect(deleteReplay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(deleteReplay)).body).toEqual(firstDeleteBody);
  });

  it("rolls back foreign-category attempts and allows the same key to retry", async () => {
    const key = "budget-foreign-category-20261018";
    // D1 difference: foreign categories and rows are looked up inside the
    // caller's household, so they answer 404 (Postgres: 403 Forbidden).
    const refused = await POST(request(PARENT, { ...BASE_BODY, category_id: OTHER_CATEGORY }, key));
    expect(refused.status).toBe(404);
    expect(txCount()).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND key = ?", FAMILY, key)).toBe(0);
    const retried = await POST(request(PARENT, BASE_BODY, key));
    expect(retried.status).toBe(201);
    expect(txCount()).toBe(1);

    addTransaction("budget-foreign-row", OTHER_FAMILY, OTHER_PARENT, OTHER_CATEGORY, 9, "Foreign row");
    expect((await patch(PARENT, "budget-foreign-row", { amount: 10 }, "budget-foreign-row-update")).status).toBe(404);
    expect((await del(PARENT, "budget-foreign-row", "budget-foreign-row-delete")).status).toBe(404);
    expect(d1.get('SELECT amount, family_id FROM "Transaction" WHERE id = ?', "budget-foreign-row")).toEqual({ amount: 9, family_id: OTHER_FAMILY });
  });

  it("rechecks live parent and feature authority before replay", async () => {
    const key = "budget-authority-replay-20261018";
    expect((await POST(request(PARENT, BASE_BODY, key))).status).toBe(201);
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "teen", PARENT);
    expect((await POST(request(PARENT, BASE_BODY, key))).status).toBe(403);
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "parent", PARENT);
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ budget: false }), FAMILY);
    expect((await POST(request(PARENT, BASE_BODY, key))).status).toBe(403);
    expect(txCount()).toBe(1);
  });
});
