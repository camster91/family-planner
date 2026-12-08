/**
 * Food suggestion feedback exactly-once opt-in aggregates on D1 (ported from
 * the PostgreSQL food-planning/ai-feedback.integration.test.ts,
 * retire-postgres step 3). Driven through recordD1FoodAiFeedback and
 * readD1FoodAiFeedbackCounts; the opt-out uses the same statements the D1
 * settings owner commits (Family switch + prepareD1BetaMetricConsentErasure).
 */
import { createSqliteD1, type SqliteD1 } from "@/__tests__/helpers/d1-harness";
import { prepareD1BetaMetricConsentErasure } from "@/lib/beta-metrics";
import { issueFoodAiFeedback } from "@/lib/food-planning/ai-feedback";
import { readD1FoodAiFeedbackCounts, recordD1FoodAiFeedback } from "../food-ai-feedback";

const actor = { userId: "fx-feedback-parent", familyId: "fx-feedback-family", role: "parent", generation: 0 };
const foreign = { userId: "fx-feedback-other-parent", familyId: "fx-feedback-other", role: "parent", generation: 0 };

describe("food suggestion feedback exactly-once opt-in aggregates on D1", () => {
  let d1: SqliteD1;
  const env = { ...process.env };
  const counts = () => readD1FoodAiFeedbackCounts(d1.db, actor.familyId);
  const setMetrics = (enabled: boolean) =>
    d1.db.batch([
      d1.db.prepare('UPDATE "Family" SET beta_metrics_enabled=?1 WHERE id=?2').bind(Number(enabled), actor.familyId),
      prepareD1BetaMetricConsentErasure(d1.db, actor, enabled),
    ]);

  beforeEach(() => {
    process.env.FAMILY_AI_USAGE_READY = "1";
    process.env.FAMILY_AI_USAGE_ROLLBACK_READY = "1";
    d1 = createSqliteD1();
    for (const who of [actor, foreign]) {
      d1.insert("Family", { id: who.familyId, name: "Synthetic feedback household", invite_code: `invite-${who.familyId}`, features: {}, beta_metrics_enabled: true });
      d1.insert("User", { id: who.userId, family_id: who.familyId, role: "parent", name: "Synthetic parent", email: `${who.userId}@example.test`, password: "x", token_version: 0 });
    }
  });
  afterEach(() => {
    d1.sql.close();
    process.env = { ...env };
  });

  it("counts concurrent copies once, rejects a foreign actor, and opt-out deletes counts without resurrecting them on retry", async () => {
    const ticket = issueFoodAiFeedback(actor);
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => recordD1FoodAiFeedback(actor, { ticket, decision: "used" }, d1.db)),
    );
    expect(results.some((r) => r.status === "fulfilled" && r.value.status === 200)).toBe(true);
    expect(await counts()).toEqual({ used: "1", kept: "0" });
    expect(d1.count("IdempotencyRecord", "family_id = ?", actor.familyId)).toBe(1);

    await expect(recordD1FoodAiFeedback(foreign, { ticket, decision: "kept" }, d1.db)).rejects.toThrow();
    expect(await readD1FoodAiFeedbackCounts(d1.db, foreign.familyId)).toEqual({ used: "0", kept: "0" });

    await setMetrics(false);
    expect(await counts()).toEqual({ used: "0", kept: "0" });
    await setMetrics(true);
    // Same ticket, different decision: the nonce-keyed receipt refuses it.
    await expect(recordD1FoodAiFeedback(actor, { ticket, decision: "kept" }, d1.db)).rejects.toThrow("IDEMPOTENCY_KEY_REUSED");
    // Same ticket and decision: replays the stored reply, never re-counts.
    const retry = await recordD1FoodAiFeedback(actor, { ticket, decision: "used" }, d1.db);
    expect(retry.replayed).toBe(true);
    expect(await counts()).toEqual({ used: "0", kept: "0" });
  });

  it("rolls the aggregate back if its deduplication receipt cannot commit", async () => {
    const ticket = issueFoodAiFeedback(actor);
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'synthetic receipt fault'); END`);
    await expect(recordD1FoodAiFeedback(actor, { ticket, decision: "used" }, d1.db)).rejects.toThrow();
    expect(await counts()).toEqual({ used: "0", kept: "0" });
    d1.sql.exec("DROP TRIGGER fail_receipt");
    expect((await recordD1FoodAiFeedback(actor, { ticket, decision: "used" }, d1.db)).status).toBe(200);
    expect(await counts()).toEqual({ used: "1", kept: "0" });
  });

  it("an opted-out household records nothing and stores no receipt", async () => {
    await setMetrics(false);
    const result = await recordD1FoodAiFeedback(actor, { ticket: issueFoodAiFeedback(actor), decision: "used" }, d1.db);
    expect(result).toMatchObject({ status: 200, body: { state: "skipped" } });
    expect(await counts()).toEqual({ used: "0", kept: "0" });
    expect(d1.count("IdempotencyRecord", "family_id = ?", actor.familyId)).toBe(0);
  });
});
