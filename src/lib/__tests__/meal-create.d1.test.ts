/**
 * Ordinary meal atomic confirmation on D1 (ported from the PostgreSQL
 * meal-create.integration.test.ts, retire-postgres step 3).
 *
 * D1 has no pre-created pending receipt row: the receipt is keyed by the
 * Idempotency-Key and written in the same batch as the FamilyMeal row
 * (executeD1PersonEffect), and only 2xx outcomes are retained. So "receipt
 * response_status stays null" becomes "no meal and no receipt row exist". The
 * expected user/family check lives in POST /api/meals/create on D1, so those
 * cases are driven through the route; the rest use the D1 twins
 * createD1MealWithReceipt / confirmD1CreatedMeal.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { POST } from "@/app/api/meals/create/route";
import { confirmD1CreatedMeal, createD1MealWithReceipt } from "@/lib/cloudflare/meals";
import { IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { mealCreateInput, type MealCreateInput } from "@/lib/meal-create-contract";

const family = "fx-meal-create-family", other = "fx-meal-create-other";
const user = "fx-meal-create-parent", otherUser = "fx-meal-create-other-parent";
const actor = { familyId: family, userId: user, role: "parent", generation: 0 };
const key = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;

const input = (): MealCreateInput =>
  mealCreateInput.parse({
    protocol: "herewoven.meal-create.v1",
    expected_user_id: user,
    expected_family_id: family,
    issued_at: new Date().toISOString(),
    date: "2026-10-19",
    meal_type: "dinner",
    recipe_name: "Fixture dinner",
    servings: 4,
  });

describe("ordinary meal atomic confirmation on D1", () => {
  const d1 = useD1();
  const meals = () => d1.count("FamilyMeal", "family_id = ?", family);
  const receipts = () => d1.count("IdempotencyRecord", "family_id = ?", family);

  beforeEach(() => {
    d1.seed.household({ id: family, features: { meals: true }, members: [{ id: user, role: "parent" }] });
    d1.seed.household({ id: other, features: { meals: true }, members: [{ id: otherUser, role: "parent" }] });
  });

  it("commits one meal and one receipt through simultaneous recovery attempts", async () => {
    const body = input();
    const results = await Promise.all([
      createD1MealWithReceipt(actor, body, key(1), d1.db),
      createD1MealWithReceipt(actor, body, key(1), d1.db),
    ]);
    const ok = results.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) expect([201, 409]).toContain(r.status);
    const saved = d1.get<{ response_status: number; response_body: string }>(
      'SELECT response_status, response_body FROM "IdempotencyRecord" WHERE key = ?', key(1))!;
    expect(saved.response_status).toBe(201);
    expect(JSON.parse(saved.response_body)).toEqual(ok[0].body);
    const id = (ok[0].body as { mealId: string }).mealId;
    expect(meals()).toBe(1);
    // A later retry replays the committed receipt.
    const again = await createD1MealWithReceipt(actor, body, key(1), d1.db);
    expect({ status: again.status, body: again.body }).toEqual({ status: 201, body: ok[0].body });
    d1.run('DELETE FROM "FamilyMeal" WHERE id = ?', id);
    const replay = await createD1MealWithReceipt(actor, body, key(1), d1.db);
    expect((await confirmD1CreatedMeal(actor, replay, d1.db)).status).toBe(409);
    expect(d1.count("FamilyMeal", "id = ?", id)).toBe(0);
  });

  it("refuses changed actor, family, token and over-age requests before creating a meal", async () => {
    let n = 10;
    for (const change of [{ expected_family_id: other }, { expected_user_id: otherUser }]) {
      const res = await json(await POST(routeRequest("/api/meals/create", {
        as: user, body: { ...input(), ...change }, headers: { "Idempotency-Key": key(n++) },
      })));
      expect(res).toEqual({ status: 403, body: { error: { code: "AUTH_CONTEXT_CHANGED" } } });
    }
    const old = { ...input(), issued_at: new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString() };
    const expired = await createD1MealWithReceipt(actor, old, key(n++), d1.db);
    expect(expired).toMatchObject({ status: 409, body: { error: { code: "MEAL_INTENT_EXPIRED" } } });
    expect((await createD1MealWithReceipt({ ...actor, generation: 1 }, input(), key(n++), d1.db)).status).toBe(401);
    expect(meals()).toBe(0);
    expect(receipts()).toBe(0);
  });

  it("rolls a created meal and its receipt back together when the batch fails", async () => {
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'Fixture receipt failure'); END`);
    await expect(createD1MealWithReceipt(actor, input(), key(20), d1.db)).rejects.toThrow();
    expect(meals()).toBe(0);
    d1.sql.exec("DROP TRIGGER fail_receipt");
    d1.sql.exec(`CREATE TRIGGER fail_meal BEFORE INSERT ON "FamilyMeal" BEGIN SELECT RAISE(ABORT, 'Fixture meal failure'); END`);
    await expect(createD1MealWithReceipt(actor, input(), key(21), d1.db)).rejects.toThrow();
    expect(meals()).toBe(0);
    expect(receipts()).toBe(0);
  });

  it("does not reuse a key for a different body or accept a missing/foreign recipe or cook", async () => {
    const body = input();
    expect((await createD1MealWithReceipt(actor, { ...body, servings: 3 }, key(30), d1.db)).status).toBe(201);
    // The lib throws D1PersonReceiptError; routes map it to a coded refusal.
    await expect(createD1MealWithReceipt(actor, body, key(30), d1.db)).rejects.toThrow("IDEMPOTENCY_KEY_REUSED");
    expect(meals()).toBe(1);

    d1.insert("Recipe", { id: "fx-meal-foreign-recipe", family_id: other, title: "Foreign", created_by: otherUser });
    let n = 31;
    for (const change of [
      { recipe_id: "missing_recipe" },
      { recipe_id: "fx-meal-foreign-recipe" },
      { cook_id: "missing_cook" },
      { cook_id: otherUser },
    ]) {
      const result = await createD1MealWithReceipt(actor, { ...body, ...change }, key(n++), d1.db);
      expect(result.status).toBe(400);
    }
    expect(meals()).toBe(1);
    expect(receipts()).toBe(1);
    expect(d1.count("FamilyMeal", "family_id = ?", other)).toBe(0);
  });
});
