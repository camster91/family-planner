// Beta usage counts (#287) on D1 (ported from beta-metrics.integration.test.ts):
// nothing is counted while a household is opted out; increments sum into one
// row per household/day/metric; the recorder prunes rows older than 13 months;
// the first-chore bucket is recorded once and only for a household's real
// first chore; turning the counts off deletes only that household's rows and
// writes one audit row; deleting the household cascades.
//
// Dropped: the scorecard query (SCORECARD_ROWS_SQL) is PostgreSQL SQL run by an
// operator script against Postgres; it has no D1 reader to port. The column
// list check used information_schema; the D1 equivalent uses PRAGMA.
import { routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { recordBetaMetric, recordChoreAssigned } from '@/lib/beta-metrics'
import { transitionD1AccountChore } from '@/lib/cloudflare/chore-state'
import { POST as CREATE_CHORE } from '@/app/api/chores/create/route'
import { PATCH as SWITCH } from '@/app/api/family/beta-metrics/route'
import { POST as CREATE_MEAL } from '@/app/api/meals/route'
import { computeScorecard, scorecardRowsSql, SCORECARD_OPTED_IN_SQL, windowStartDay } from '@/lib/beta-scorecard'

jest.mock('@/lib/notifications-server', () => require('@/__tests__/helpers/two-household').notificationsMock)

const FAM = 'betaint-family'
const FAM2 = 'betaint-family-2'
const FAM3 = 'betaint-family-3'
const PARENT = 'betaint-parent'
const CHILD = 'betaint-child'
const PARENT2 = 'betaint-parent-2'
const PARENT3 = 'betaint-parent-3'
const NOW = new Date()
const TODAY = NOW.toISOString().slice(0, 10)
const NO_PRISMA = undefined as never

describe('beta usage counts on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: 'parent', name: 'Robin' }, { id: CHILD, role: 'child', name: 'Kit' }] })
    // Household 2 registered an hour ago: its first chore is "slow".
    d1.seed.household({ id: FAM2, members: [{ id: PARENT2, role: 'parent', name: 'Sam', created_at: new Date(Date.now() - 60 * 60 * 1000) }] })
    d1.seed.household({ id: FAM3, members: [{ id: PARENT3, role: 'parent', name: 'Lee' }] })
  })
  afterEach(() => jest.restoreAllMocks())

  const rows = (familyId: string) =>
    d1.all<{ day: string; metric: string; count: number }>(
      'SELECT day, metric, count FROM "BetaMetricDaily" WHERE family_id = ? ORDER BY day, metric',
      familyId,
    )
  const count = (familyId: string, metric: string) =>
    rows(familyId).filter((r) => r.metric === metric).reduce((n, r) => n + r.count, 0)
  const setEnabled = (familyId: string, on: boolean) => d1.run('UPDATE "Family" SET beta_metrics_enabled = ? WHERE id = ?', on, familyId)
  const record = (familyId: string, metric: Parameters<typeof recordBetaMetric>[1]) => recordBetaMetric(familyId, metric)
  const chore = (id: string, familyId: string, by: string) =>
    d1.insert('Chore', { id, family_id: familyId, title: id, assigned_to: by, created_by: by, due_date: new Date(`${TODAY}T00:00:00Z`) })

  it('a new household is opted out, and nothing is counted while it is', async () => {
    expect(d1.get<{ b: number }>('SELECT beta_metrics_enabled AS b FROM "Family" WHERE id = ?', FAM)!.b).toBe(0)
    await record(FAM, 'event_created')
    expect(rows(FAM)).toEqual([])
  })

  it('concurrent increments sum exactly into one row per household, day and metric', async () => {
    setEnabled(FAM, true)
    setEnabled(FAM2, true)
    await Promise.all([
      ...Array.from({ length: 40 }, () => record(FAM, 'chore_completed')),
      ...Array.from({ length: 10 }, () => record(FAM, 'reward_claimed')),
      ...Array.from({ length: 7 }, () => record(FAM2, 'chore_completed')),
    ])
    expect(rows(FAM).map((r) => [r.metric, r.count])).toEqual([
      ['chore_completed', 40],
      ['reward_claimed', 10],
    ])
    expect(rows(FAM).every((r) => r.day === TODAY)).toBe(true)
    expect(count(FAM2, 'chore_completed')).toBe(7)
    // Only the four columns exist: no user, text or content anywhere.
    expect(d1.all<{ name: string }>('PRAGMA table_info("BetaMetricDaily")').map((c) => c.name)).toEqual(['family_id', 'day', 'metric', 'count'])
  })

  it('prunes the household’s rows older than 13 months when it records, and keeps newer ones', async () => {
    setEnabled(FAM, true)
    const old = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() - 14, 1)).toISOString().slice(0, 10)
    const kept = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() - 12, 1)).toISOString().slice(0, 10)
    d1.insert('BetaMetricDaily', [
      { family_id: FAM, day: old, metric: 'event_created', count: 3 },
      { family_id: FAM, day: kept, metric: 'event_created', count: 2 },
      { family_id: FAM2, day: old, metric: 'event_created', count: 5 },
    ])
    await record(FAM, 'event_created')
    expect(rows(FAM).filter((r) => r.metric === 'event_created').map((r) => r.day)).toEqual([kept, TODAY])
    // Another household's old row waits for that household's own next count.
    expect(count(FAM2, 'event_created')).toBe(5)
  })

  it('the scorecard queries run on D1 and number households without their ids', async () => {
    setEnabled(FAM, true)
    setEnabled(FAM2, true)
    await record(FAM, 'meal_planned')
    await record(FAM2, 'event_created')
    const rows = d1.all<{ household: number; day: string; metric: string; count: number }>(scorecardRowsSql(windowStartDay(TODAY)))
    expect(rows.map((r) => r.household).sort()).toEqual([1, 2])
    expect(JSON.stringify(rows)).not.toContain(FAM)
    expect(rows.every((r) => r.day === TODAY && r.count === 1)).toBe(true)
    const optedIn = d1.all<{ n: number }>(SCORECARD_OPTED_IN_SQL)[0].n
    expect(optedIn).toBe(2)
    expect(computeScorecard({ rows, householdsOptedIn: optedIn }, TODAY).criteria.length).toBeGreaterThan(0)
  })

  it('planning a meal through the route counts it once; a keyed replay adds nothing', async () => {
    setEnabled(FAM, true)
    const plan = () =>
      CREATE_MEAL(routeRequest('/api/meals', {
        as: PARENT,
        headers: { 'Idempotency-Key': 'beta-meal-key-0001' },
        body: { date: TODAY, meal_type: 'dinner', recipe_name: 'Tacos' },
      }))
    const first = await plan()
    expect(first.status).toBeLessThan(300)
    expect(count(FAM, 'meal_planned')).toBe(1)
    const again = await plan()
    expect(again.headers.get('Idempotency-Replayed')).toBe('true')
    expect(count(FAM, 'meal_planned')).toBe(1)
  })

  it('assigning the first chore through the route records the assignment and one "within 10 minutes" bucket', async () => {
    setEnabled(FAM, true)
    const create = (title: string) =>
      CREATE_CHORE(routeRequest('/api/chores/create', { as: PARENT, body: { title, assigned_to: CHILD, due_date: TODAY, points: 5 } }))
    expect((await create('Feed the cat')).status).toBe(200)
    expect((await create('Water plants')).status).toBe(200)
    expect(count(FAM, 'chore_assigned')).toBe(2)
    expect(count(FAM, 'first_chore_within_10m')).toBe(1)
    expect(count(FAM, 'first_chore_after_10m')).toBe(0)
    // The bucket is stored under today's UTC day like every other count, so the
    // retention prune of a later count does not mistake it for an old row.
    expect(rows(FAM).find((r) => r.metric === 'first_chore_within_10m')?.day).toBe(TODAY)
    await record(FAM, 'event_created')
    expect(count(FAM, 'first_chore_within_10m')).toBe(1)

    // Completing it counts once; a repeated completion adds nothing.
    const id = d1.get<{ id: string }>('SELECT id FROM "Chore" WHERE family_id = ? AND title = ?', FAM, 'Feed the cat')!.id
    const complete = () =>
      transitionD1AccountChore({ userId: CHILD, familyId: FAM, role: 'child', generation: 0 }, { kind: 'complete', choreId: id, key: null, input: { choreId: id } })
    const first = await complete()
    expect(first.completed).toBeTruthy()
    if (first.completed) await record(FAM, 'chore_completed')
    const second = await complete()
    expect(second.completed).toBeFalsy()
    expect(count(FAM, 'chore_completed')).toBe(1)
  })

  it('a household that registered an hour before its first chore gets the "after 10 minutes" bucket', async () => {
    setEnabled(FAM2, true)
    chore('betaint-tidy', FAM2, PARENT2)
    await recordChoreAssigned(FAM2, { id: 'betaint-tidy' })
    await recordChoreAssigned(FAM2, { id: 'betaint-tidy' })
    expect(count(FAM2, 'first_chore_after_10m')).toBe(1)
    expect(count(FAM2, 'first_chore_within_10m')).toBe(0)
  })

  it('a household that opts in after its first chore never gets a bucket (a late opt-in is not "slow")', async () => {
    chore('betaint-early', FAM3, PARENT3)
    setEnabled(FAM3, true)
    // Strictly later than the first chore.
    d1.insert('Chore', { id: 'betaint-later', family_id: FAM3, title: 'Later', assigned_to: PARENT3, created_by: PARENT3, due_date: new Date(`${TODAY}T00:00:00Z`), created_at: new Date(Date.now() + 1000) })
    await recordChoreAssigned(FAM3, { id: 'betaint-later' })
    expect(count(FAM3, 'chore_assigned')).toBe(1)
    expect(count(FAM3, 'first_chore_within_10m')).toBe(0)
    expect(count(FAM3, 'first_chore_after_10m')).toBe(0)
  })

  it('a parent turning it off deletes only that household’s counts and writes one audit row', async () => {
    setEnabled(FAM, true)
    setEnabled(FAM2, true)
    await record(FAM, 'meal_planned')
    await record(FAM2, 'meal_planned')
    const before2 = rows(FAM2)
    expect(before2.length).toBeGreaterThan(0)

    const [res] = await Promise.all([
      SWITCH(routeRequest('/api/family/beta-metrics', { as: PARENT, method: 'PATCH', body: { enabled: false } })),
      ...Array.from({ length: 20 }, () => record(FAM, 'meal_planned')),
    ])
    expect(res.status).toBe(200)
    // Whichever order they ran in, nothing is left once the switch is off.
    expect(rows(FAM)).toEqual([])
    await record(FAM, 'meal_planned')
    expect(rows(FAM)).toEqual([])
    expect(rows(FAM2)).toEqual(before2)
    expect(d1.count('AuditLog', 'family_id = ? AND action = ?', FAM, 'beta_metrics.turned_off')).toBe(1)

    // A child cannot switch it back on.
    const child = await SWITCH(routeRequest('/api/family/beta-metrics', { as: CHILD, method: 'PATCH', body: { enabled: true } }))
    expect(child.status).toBe(403)
  })

  it('deleting the household deletes its counts (ON DELETE CASCADE)', async () => {
    setEnabled(FAM2, true)
    await record(FAM2, 'event_created')
    expect(rows(FAM2).length).toBeGreaterThan(0)
    d1.run('DELETE FROM "User" WHERE family_id = ?', FAM2)
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM2)
    expect(d1.count('BetaMetricDaily', 'family_id = ?', FAM2)).toBe(0)
  })
})
