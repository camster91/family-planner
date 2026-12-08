/**
 * Owned bulk transaction rollback on D1 (ported from the PostgreSQL
 * server.integration.test.ts, retire-postgres step 3).
 *
 * The Postgres case flipped prepRecoveryEnabled() between the pre-check and the
 * in-transaction re-check of persistOwnedPrep. D1 has no interactive
 * transaction: the readiness gate runs in handleD1PrepRecoveryHttp before
 * mutateD1MealPrep, and the session, meals and receipt are written in one
 * batch. The D1 guarantee asserted here is therefore the batch's atomicity: a
 * failure inside the batch leaves no session, meal or receipt, the retry with
 * the same key commits once, and a further retry replays without duplicating.
 */
import { randomUUID } from "node:crypto";
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { mutateD1MealPrep } from "@/lib/cloudflare/meal-bulk";
import { prepCommand, PREP_RECOVERY } from "../contract";

const family = "fx-owned-prep-family", other = "fx-owned-prep-other";
const user = "fx-owned-prep-parent", otherUser = "fx-owned-prep-other-parent";
const actor = { familyId: family, userId: user, role: "parent", generation: 0 };

describe("owned bulk batch rollback on D1", () => {
  const d1 = useD1();
  const count = (table: string, familyId = family) => d1.count(table, "family_id = ?", familyId);

  beforeEach(() => {
    d1.seed.household({ id: family, features: { meals: true }, members: [{ id: user, role: "parent", email_verified: true }] });
    d1.seed.household({ id: other, features: { meals: true }, members: [{ id: otherUser, role: "parent", email_verified: true }] });
  });

  it("rolls back canonical rows and the success receipt if the batch fails, then commits once on retry", async () => {
    const command = prepCommand.parse({
      protocol: PREP_RECOVERY,
      kind: "create",
      generation: 0,
      role: "parent",
      issuedAt: new Date().toISOString(),
      input: {
        expected_user_id: user,
        expected_family_id: family,
        prepared_on: "2026-10-22",
        next_prep_on: null,
        dishes: [{
          name: "Synthetic rice",
          total_servings: 2,
          reserve_storage: "fridge",
          meals: [{ date: "2026-10-23", meal_type: "dinner", servings: 1 }],
        }],
      },
    });
    const key = randomUUID();
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'Fixture receipt failure'); END`);
    await expect(mutateD1MealPrep(actor, command.input as never, key, d1.db)).rejects.toThrow();
    expect(count("MealPrepSession")).toBe(0);
    expect(count("MealBatch")).toBe(0);
    expect(count("FamilyMeal")).toBe(0);
    expect(count("IdempotencyRecord")).toBe(0);

    d1.sql.exec("DROP TRIGGER fail_receipt");
    expect((await mutateD1MealPrep(actor, command.input as never, key, d1.db)).status).toBe(201);
    expect(count("MealPrepSession")).toBe(1);
    expect(count("FamilyMeal")).toBe(1);
    const replay = await mutateD1MealPrep(actor, command.input as never, key, d1.db);
    expect(replay.status).toBe(201);
    expect(replay.replayed).toBe(true);
    expect(count("FamilyMeal")).toBe(1);
    expect(count("MealPrepSession", other)).toBe(0);
    expect(count("FamilyMeal", other)).toBe(0);
  });
});
