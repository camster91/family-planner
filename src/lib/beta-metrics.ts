import type { D1Statement, D1Store } from '@/lib/cloudflare/database'

export const BETA_METRICS = [
  // Activation: family creation, invite (a member joined), first assignment.
  'member_joined',
  // Optional, fixed-vocabulary AI choices; never prompt/recipe/record content.
  'food_ai_choices_used',
  'food_ai_choices_kept',
  // Weekly core loop: plans week -> assigns chore -> child completes ->
  // parent verifies -> child claims reward.
  'event_created',
  'meal_planned',
  'chore_assigned',
  'chore_completed',
  'chore_verified',
  'reward_claimed',
  // Time to first value: the household's first chore, bucketed by the time
  // since its first member registered (the median is <= 10 minutes exactly
  // when more than half of the households are in the first bucket).
  'first_chore_within_10m',
  'first_chore_after_10m',
] as const

export type BetaMetric = (typeof BETA_METRICS)[number]

/** Metrics a caller records directly; the first-chore buckets come from `recordChoreAssigned`. */
export type DirectBetaMetric = Exclude<BetaMetric, 'first_chore_within_10m' | 'first_chore_after_10m'>

/** Retention: 13 calendar months (UTC days). */
export const BETA_METRICS_RETENTION_MONTHS = 13

export function isBetaMetric(value: unknown): value is BetaMetric {
  return typeof value === 'string' && (BETA_METRICS as readonly string[]).includes(value)
}

/** `YYYY-MM-DD` of `now` in UTC. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10)
}

/** The first UTC day that is still kept on `now` (rows before it are pruned). */
export function retentionCutoffDay(now: Date): string {
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - BETA_METRICS_RETENTION_MONTHS, now.getUTCDate())
  )
  return utcDay(cutoff)
}

/**
 * Build the native aggregate statements in one place.  The feedback receipt
 * uses these same statements inside its idempotent batch, while ordinary D1
 * callers use them after their domain write commits.  Keeping the SQL here
 * preserves the single-writer boundary for BetaMetricDaily.
 */
export function prepareD1BetaMetricEffects(
  db: Pick<D1Store, 'prepare'>,
  familyId: string,
  metric: DirectBetaMetric,
  now: Date,
): D1Statement[] {
  if (!isBetaMetric(metric) || metric.startsWith('first_chore_'))
    throw new Error('Beta metric unavailable')
  if (typeof familyId !== 'string' || familyId.length === 0)
    throw new Error('Beta metric household unavailable')
  return [
    db.prepare(`INSERT INTO "BetaMetricDaily" (family_id,day,metric,count)
      SELECT id,?1,?2,1 FROM "Family" WHERE id=?3 AND beta_metrics_enabled=1
      ON CONFLICT (family_id,day,metric) DO UPDATE SET count="BetaMetricDaily".count+1`)
      .bind(utcDay(now), metric, familyId),
    db.prepare(`DELETE FROM "BetaMetricDaily" WHERE family_id=?1 AND day<?2
      AND EXISTS (SELECT 1 FROM "Family" WHERE id=?1 AND beta_metrics_enabled=1)`)
      .bind(familyId, retentionCutoffDay(now)),
  ]
}

function logFailure(error: unknown) {
  // Never the household id, never the metric's context.
  console.warn('Beta metric not recorded:', error instanceof Error ? error.name : 'unknown error')
}

/**
 * Add one to today's count of `metric` for the household, if it has the
 * counts turned on. One statement: the household row is read `FOR SHARE`, so a
 * parent turning the counts off (which locks the row, then deletes) either
 * waits for this increment and deletes it, or makes this a no-op.
 */
export async function recordBetaMetric(
  familyId: string,
  metric: DirectBetaMetric,
  options: { now?: Date } = {}
): Promise<void> {
  try {
    if (!isBetaMetric(metric) || metric.startsWith('first_chore_')) {
      console.warn('Beta metric not recorded: unknown metric name')
      return
    }
    if (typeof familyId !== 'string' || familyId.length === 0) return
    const { getD1Database } = await import('@/lib/cloudflare/database')
    const store = await getD1Database()
    const now = options.now ?? new Date()
    await store.batch(prepareD1BetaMetricEffects(store, familyId, metric, now))
    return
  } catch (error) {
    logFailure(error)
  }
}

/**
 * A parent assigned a chore (`chore` is the row just created). Records
 * `chore_assigned`, and when it is the household's first chore, one of the two
 * time-to-first-value buckets: the chore's creation time minus the earliest
 * member registration of the household, at most once per household. A
 * household that turned the counts on after its first chore gets no bucket
 * (an earlier chore exists), so a late opt-in is never misread as slow.
 */
export async function recordChoreAssigned(
  familyId: string,
  chore: { id: string },
  options: { now?: Date } = {}
): Promise<void> {
  await recordBetaMetric(familyId, 'chore_assigned', options)
  try {
    const { getD1Database } = await import('@/lib/cloudflare/database')
    await (await getD1Database()).withSession('first-primary').prepare(`INSERT INTO "BetaMetricDaily"(family_id,day,metric,count)
      SELECT f.id,?1,CASE WHEN c.created_at-(SELECT MIN(u.created_at) FROM "User" u WHERE u.family_id=f.id)<=600000
        THEN 'first_chore_within_10m' ELSE 'first_chore_after_10m' END,1
      FROM "Family" f JOIN "Chore" c ON c.id=?2 AND c.family_id=f.id WHERE f.id=?3 AND f.beta_metrics_enabled=1
      AND NOT EXISTS(SELECT 1 FROM "Chore" e WHERE e.family_id=f.id AND e.id<>c.id AND e.created_at<=c.created_at)
      AND NOT EXISTS(SELECT 1 FROM "BetaMetricDaily" b WHERE b.family_id=f.id AND b.metric IN ('first_chore_within_10m','first_chore_after_10m'))
      ON CONFLICT(family_id,day,metric) DO UPDATE SET count=count+1`)
      .bind(utcDay(options.now ?? new Date()),chore.id,familyId).run()
  } catch (error) { logFailure(error) }
  return
}

/** Internal native consent erasure. The settings owner commits this statement
 * with its current-parent audit/switch batch; no separate unguarded writer. */
export function prepareD1BetaMetricConsentErasure(
  db: Pick<import('@/lib/cloudflare/database').D1Store, 'prepare'>,
  actor: { userId: string; familyId: string; generation: number }, enabled: boolean,
) {
  return db.prepare(`DELETE FROM "BetaMetricDaily" WHERE family_id=?2 AND ?4=0
    AND EXISTS(SELECT 1 FROM "User" a WHERE a.id=?1 AND a.family_id=?2 AND a.role='parent' AND a.token_version=?3)`)
    .bind(actor.userId,actor.familyId,actor.generation,Number(enabled))
}
