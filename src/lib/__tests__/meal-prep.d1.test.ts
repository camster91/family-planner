/**
 * Multi-dish prep batches on D1 (ported from the PostgreSQL
 * meal-prep.integration.test.ts, retire-postgres step 3).
 *
 * Driven through POST /api/meals/bulk (create) and POST /api/meals/bulk/actions
 * with HEREWOVEN_STORAGE=d1 (mealPrepMutation -> mutateD1MealPrep). Each case
 * builds its own session instead of sharing state across `it` blocks.
 *
 * Not ported (D1 differences / scope):
 * - "preserves existing child meal edits" and "detaches both references when a
 *   free-text dish becomes independent": these drove mutateBatchedMeal
 *   (Postgres-only lib). D1's ordinary meal writer refuses batched meals
 *   ("Batch meals must be changed through meal prep."), so there is no D1 twin.
 * - The two grocery cases ("scales linked grocery meals...", "rechecks
 *   prepared-only reuse...") drove addRecipeToGroceries(prisma); not ported in
 *   this pass.
 */
import { randomUUID } from "node:crypto";
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { POST as CREATE } from "@/app/api/meals/bulk/route";
import { POST as ACTION } from "@/app/api/meals/bulk/actions/route";

const family = "fx-bulk-family", other = "fx-bulk-other";
const user = "fx-bulk-parent", otherUser = "fx-bulk-other-parent";
const context = { expected_family_id: family, expected_user_id: user };
const draft = () => ({
  ...context,
  prepared_on: "2026-10-12",
  next_prep_on: "2026-10-19",
  dishes: [
    { name: "Soup", total_servings: 10, reserve_storage: "freezer", meals: [{ date: "2026-10-13", meal_type: "dinner", servings: 4 }] },
    { name: "Rice", total_servings: 6, reserve_storage: "fridge", meals: [] },
  ],
});

describe("multi-dish prep batches on D1", () => {
  const d1 = useD1();
  const create = (body: unknown, key = randomUUID()) =>
    CREATE(routeRequest("/api/meals/bulk", { as: user, body, headers: { "Idempotency-Key": key } }));
  const action = async (input: Record<string, unknown>, as = user) =>
    json(await ACTION(routeRequest("/api/meals/bulk/actions", { as, body: { ...context, ...input }, headers: { "Idempotency-Key": randomUUID() } })));
  async function seeded() {
    const res = await json(await create(draft()));
    expect(res.status).toBe(201);
    const body = res.body as { sessionId: string; batchIds: string[]; mealIds: string[] };
    return { sessionId: body.sessionId, batchId: body.batchIds[0], mealId: body.mealIds[0] };
  }

  beforeEach(() => {
    d1.seed.household({ id: family, features: { meals: true }, members: [{ id: user, role: "parent", email_verified: true }] });
    d1.seed.household({ id: other, features: { meals: true }, members: [{ id: otherUser, role: "parent", email_verified: true }] });
  });

  it("commits both dishes, canonical meal and receipt together; replay creates nothing", async () => {
    const key = randomUUID();
    const first = await create(draft(), key);
    expect(first.status).toBe(201);
    const body = await first.json();
    expect(body.batchIds).toHaveLength(2);
    expect(body.mealIds).toHaveLength(1);
    const replay = await create(draft(), key);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await replay.json()).toEqual(body);
    expect(d1.count("MealPrepSession", "family_id = ?", family)).toBe(1);
    expect(d1.count("MealBatch", "family_id = ?", family)).toBe(2);
    expect(d1.count("FamilyMeal", "family_id = ?", family)).toBe(1);
    expect(d1.get<{ response_status: number }>('SELECT response_status FROM "IdempotencyRecord" WHERE key = ?', key)!.response_status).toBe(201);
  });

  it("refuses eaten before preparation, then prevents consumption of reserved portions", async () => {
    const { sessionId, batchId, mealId } = await seeded();
    expect((await action({ action: "eaten", batch_id: batchId, servings: 1 })).status).toBe(409);
    expect((await action({ action: "prepared", session_id: sessionId })).status).toBe(200);
    expect((await action({ action: "eaten", batch_id: batchId, servings: 7 })).status).toBe(409);
    expect((await action({ action: "eaten", batch_id: batchId, meal_id: mealId, servings: 2 })).status).toBe(201);
  });

  it("lets only one of two simultaneous allocations reserve the final six portions", async () => {
    const { batchId } = await seeded();
    const input = { action: "allocate", batch_id: batchId, meals: [{ date: "2026-10-14", meal_type: "lunch", servings: 6 }] };
    const results = await Promise.all([action(input), action(input)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(d1.count("FamilyMeal", "batch_id = ?", batchId)).toBe(2);
  });

  it("preserves eaten portions through delete and restores only the outstanding reservation", async () => {
    const { sessionId, batchId, mealId } = await seeded();
    expect((await action({ action: "prepared", session_id: sessionId })).status).toBe(200);
    expect((await action({ action: "eaten", batch_id: batchId, meal_id: mealId, servings: 2 })).status).toBe(201);
    expect((await action({ action: "allocate", batch_id: batchId, meals: [{ date: "2026-10-14", meal_type: "lunch", servings: 6 }] })).status).toBe(201);
    const meal = d1.get<{ batch_allocation_key: string }>('SELECT batch_allocation_key FROM "FamilyMeal" WHERE id = ?', mealId)!;
    d1.run('DELETE FROM "FamilyMeal" WHERE id = ?', mealId);
    expect(d1.count("MealBatchConsumption", "batch_id = ? AND meal_id IS NULL", batchId)).toBe(1);
    const restored = await action({
      action: "allocate", batch_id: batchId, restore_allocation_key: meal.batch_allocation_key,
      meals: [{ date: "2026-10-13", meal_type: "dinner", servings: 4 }],
    });
    expect(restored.status).toBe(201);
    expect((await action({ action: "allocate", batch_id: batchId, meals: [{ date: "2026-10-15", meal_type: "dinner", servings: 1 }] })).status).toBe(409);
  });

  it("compares next prep before replacing it and refuses stale household and roles", async () => {
    const { sessionId } = await seeded();
    expect((await action({ action: "next-prep", session_id: sessionId, next_prep_on: "2026-10-20", expected_next_prep_on: null })).status).toBe(409);
    expect((await action({ action: "next-prep", session_id: sessionId, next_prep_on: "2026-10-20", expected_next_prep_on: "2026-10-19" })).status).toBe(200);
    expect((await action({ action: "prepared", session_id: "foreign-session" })).status).toBe(404);
    expect((await action({ action: "prepared", session_id: sessionId, expected_family_id: other })).status).toBe(403);
    const foreign = await json(await ACTION(routeRequest("/api/meals/bulk/actions", {
      as: otherUser, body: { expected_family_id: other, expected_user_id: otherUser, action: "prepared", session_id: sessionId },
      headers: { "Idempotency-Key": randomUUID() },
    })));
    expect(foreign.status).toBe(404);
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "child", user);
    expect((await action({ action: "prepared", session_id: sessionId })).status).toBe(403);
    expect(d1.get<{ prepared_at: number | null }>('SELECT prepared_at FROM "MealPrepSession" WHERE id = ?', sessionId)!.prepared_at).toBeNull();
  });

  it("rolls back all dishes, meals and the receipt if the batch fails after writing", async () => {
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
    expect((await create(draft())).status).toBeGreaterThanOrEqual(500);
    expect(d1.count("MealPrepSession", "family_id = ?", family)).toBe(0);
    expect(d1.count("MealBatch", "family_id = ?", family)).toBe(0);
    expect(d1.count("FamilyMeal", "family_id = ?", family)).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ?", family)).toBe(0);
  });
});
