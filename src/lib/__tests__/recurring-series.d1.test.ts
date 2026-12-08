// Recurring series keep going after the first window, on D1 (ported from
// recurring-series.integration.test.ts). Completing a generated copy extends
// the series, repeat completes add nothing, the read-time top-up is idempotent
// and household-scoped, PATCH once -> weekly starts a series (and stopping it
// keeps history), DELETE protects anchors, and create writes the chore and its
// copies in one batch. The PostgreSQL advisory-lock races are replaced by a
// change committed after the route's reads and before its write batch: D1's
// guarantee is that the batch re-checks what it read, not that a lock waits.
import { json, routeRequest, setCloudflareTestEnv, useD1 } from '@/__tests__/helpers/d1-harness'
import type { D1Store } from '@/lib/cloudflare/database'
import { transitionD1AccountChore } from '@/lib/cloudflare/chore-state'
import { expandD1RecurringSeries, topUpD1HouseholdSeries } from '@/lib/cloudflare/recurring-chores'
import { DELETE, PATCH } from '@/app/api/chores/route'
import { POST as CREATE } from '@/app/api/chores/create/route'

jest.mock('@/lib/notifications-server', () => require('@/__tests__/helpers/two-household').notificationsMock)

const FAM = 'rsd1-family'
const FAM2 = 'rsd1-family-2'
const PARENT = 'rsd1-parent'
const OTHER = 'rsd1-other'
const ASSIGNEE = 'rsd1-assignee'
const NOW0 = new Date('2026-10-05T12:00:00Z')
const NOW1 = new Date('2026-10-20T12:00:00Z')
const day = (iso: string) => new Date(`${iso}T00:00:00Z`)

describe('recurring chore series on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: 'parent', name: 'Robin' }, { id: ASSIGNEE, role: 'child', name: 'Assigned' }] })
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: 'parent', name: 'Other' }] })
  })

  function chore(id: string, fields: Record<string, unknown>) {
    d1.insert('Chore', { id, family_id: FAM, title: `Bins ${id}`, assigned_to: PARENT, created_by: PARENT, frequency: 'once', ...fields })
  }
  function weeklyTemplate(id: string, familyId: string, owner: string, due: Date) {
    d1.insert('Chore', { id, family_id: familyId, title: `Bins ${id}`, assigned_to: owner, created_by: owner, due_date: due, frequency: 'weekly', recurrence_id: id, is_template: 1 })
  }
  const seriesDays = (templateId: string) =>
    d1.all<{ due_date: number }>('SELECT due_date FROM "Chore" WHERE recurrence_id = ? ORDER BY due_date, id', templateId)
      .map((r) => new Date(r.due_date).toISOString().slice(0, 10))
  const copyOn = (templateId: string, iso: string) =>
    d1.get<{ id: string }>('SELECT id FROM "Chore" WHERE recurrence_id = ? AND due_date = ?', templateId, day(iso).getTime())!.id
  const complete = (choreId: string, now: Date) =>
    transitionD1AccountChore(
      { userId: PARENT, familyId: FAM, role: 'parent', generation: 0 },
      { kind: 'complete', choreId, key: null, input: { choreId } },
      { now },
    )
  const row = (id: string) => d1.get<Record<string, unknown>>('SELECT * FROM "Chore" WHERE id = ?', id) ?? null
  const patch = (body: unknown) => PATCH(routeRequest('/api/chores', { as: PARENT, method: 'PATCH', body }))
  const del = (body: unknown, as = PARENT) => DELETE(routeRequest('/api/chores', { as, method: 'DELETE', body }))

  /** Commit `change` after the route's reads, immediately before its first write batch. */
  function raceBeforeBatch(change: () => unknown) {
    let fired = false
    const fire = async () => {
      if (fired) return
      fired = true
      await change()
    }
    const wrapBatch = (batch: D1Store['batch']) => async (statements: Parameters<D1Store['batch']>[0]) => {
      await fire()
      return batch(statements)
    }
    const racing = new Proxy(d1.db, {
      get(target, property, receiver) {
        if (property === 'batch') return wrapBatch(target.batch.bind(target))
        if (property === 'withSession') {
          return (...args: Parameters<D1Store['withSession']>) => {
            const session = target.withSession(...args)
            return new Proxy(session, {
              get(s, p, r) {
                if (p === 'batch') return wrapBatch(s.batch.bind(s) as D1Store['batch'])
                return Reflect.get(s, p, r)
              },
            })
          }
        }
        return Reflect.get(target, property, receiver)
      },
    })
    setCloudflareTestEnv({ DB: racing })
    return () => fired
  }

  it.each([null, 'Evening reset'])('monthly series %s restores the template day after short months', async (routine) => {
    const id = 'rsd1-monthly'
    chore(id, { title: 'Monthly reset', due_date: day('2026-01-31'), frequency: 'monthly', recurrence_id: id, is_template: 1, routine, routine_order: routine ? 1 : null })
    await expandD1RecurringSeries(id, FAM, day('2026-01-31'), d1.db)
    expect(seriesDays(id)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31'])
    const copy = copyOn(id, '2026-02-28')
    expect((await complete(copy, day('2026-02-28'))).status).toBe(200)
    expect(seriesDays(id)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
    await complete(copy, day('2026-02-28'))
    expect(seriesDays(id)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
    await expandD1RecurringSeries(id, FAM, day('2026-03-31'), d1.db)
    expect(seriesDays(id)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'])
    expect(d1.all<{ routine: string | null }>('SELECT routine FROM "Chore" WHERE recurrence_id = ?', id).every((r) => r.routine === routine)).toBe(true)
    expect(await expandD1RecurringSeries(id, FAM2, day('2026-05-31'), d1.db)).toBe(0)
  })

  it('tops up a stale January-31 series on March 1 without underfilling the monthly window', async () => {
    const id = 'rsd1-stale-monthly'
    chore(id, { title: 'Monthly reset', due_date: day('2026-01-31'), frequency: 'monthly', recurrence_id: id, is_template: 1 })
    await expandD1RecurringSeries(id, FAM, day('2026-01-31'), d1.db)
    expect(await expandD1RecurringSeries(id, FAM, day('2026-03-01'), d1.db)).toBe(2)
    expect(seriesDays(id)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'])
    expect(await expandD1RecurringSeries(id, FAM, day('2026-03-01'), d1.db)).toBe(0)
  })

  it('preserves old overflow occurrences and completed history while new dates use the original anchor', async () => {
    const id = 'rsd1-old-monthly'
    chore(id, { title: 'Old monthly', due_date: day('2026-01-31'), frequency: 'monthly', recurrence_id: id, is_template: 1, status: 'completed', completed_at: day('2026-01-31') })
    chore('rsd1-old-overflow', { title: 'Old monthly', due_date: day('2026-03-03'), recurrence_id: id })
    await expandD1RecurringSeries(id, FAM, day('2026-03-03'), d1.db)
    expect(seriesDays(id)).toEqual(['2026-01-31', '2026-03-03', '2026-04-30', '2026-05-31'])
    expect(row(id)).toMatchObject({ status: 'completed', completed_at: day('2026-01-31').getTime() })
    expect(await expandD1RecurringSeries(id, FAM, day('2026-03-03'), d1.db)).toBe(0)
  })

  it('completing a generated copy extends the series; repeat completes add nothing', async () => {
    weeklyTemplate('rsd1-t1', FAM, PARENT, day('2026-10-05'))
    await expandD1RecurringSeries('rsd1-t1', FAM, NOW0, d1.db)
    expect(seriesDays('rsd1-t1')).toEqual(['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26'])

    const copy = copyOn('rsd1-t1', '2026-10-19')
    expect(row(copy)).toMatchObject({ frequency: 'once' })
    expect((await complete(copy, NOW1)).status).toBe(200)
    const extended = seriesDays('rsd1-t1')
    expect(extended).toEqual(['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16'])

    await complete(copy, NOW1)
    expect(seriesDays('rsd1-t1')).toEqual(extended)
    expect((await complete(copyOn('rsd1-t1', '2026-10-26'), NOW1)).status).toBe(200)
    expect(seriesDays('rsd1-t1')).toEqual(extended)
  })

  it('the read-time top-up is idempotent and household-scoped', async () => {
    weeklyTemplate('rsd1-t2', FAM, PARENT, day('2026-10-05'))
    weeklyTemplate('rsd1-t3', FAM2, OTHER, day('2026-10-05'))
    await expandD1RecurringSeries('rsd1-t2', FAM, NOW0, d1.db)
    await expandD1RecurringSeries('rsd1-t3', FAM2, NOW0, d1.db)
    const otherBefore = seriesDays('rsd1-t3')

    expect(await topUpD1HouseholdSeries(FAM, NOW1, d1.db)).toBe(3)
    const after = seriesDays('rsd1-t2')
    expect(after.slice(-3)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16'])
    expect(await topUpD1HouseholdSeries(FAM, NOW1, d1.db)).toBe(0)
    expect(seriesDays('rsd1-t2')).toEqual(after)
    expect(seriesDays('rsd1-t3')).toEqual(otherBefore)
    // A template id from another household is never expanded for this one.
    expect(await expandD1RecurringSeries('rsd1-t3', FAM, NOW1, d1.db)).toBe(0)
    expect(seriesDays('rsd1-t3')).toEqual(otherBefore)
  })

  it('PATCH once -> weekly starts a series; a copy ignores frequency; template -> once stops it', async () => {
    const now = new Date()
    const todayDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    chore('rsd1-p1', { title: 'Water plants', due_date: todayDay })

    const res = await json(await patch({ choreId: 'rsd1-p1', title: 'Water the plants', frequency: 'weekly' }))
    expect(res.status).toBe(200)
    expect(res.body.chore).toMatchObject({ id: 'rsd1-p1', title: 'Water the plants', frequency: 'weekly' })
    expect(row('rsd1-p1')).toMatchObject({ is_template: 1, recurrence_id: 'rsd1-p1', frequency: 'weekly' })
    const copies = d1.all<{ id: string; frequency: string; is_template: number; title: string }>(
      'SELECT id, frequency, is_template, title FROM "Chore" WHERE recurrence_id = ? AND id <> ? ORDER BY due_date', 'rsd1-p1', 'rsd1-p1')
    expect(copies).toHaveLength(3)
    expect(copies.every((c) => c.frequency === 'once' && !c.is_template && c.title === 'Water the plants')).toBe(true)

    // Saving again with the same frequency adds nothing.
    expect((await patch({ choreId: 'rsd1-p1', frequency: 'weekly' })).status).toBe(200)
    expect(d1.count('Chore', 'recurrence_id = ?', 'rsd1-p1')).toBe(4)

    // An older edit form posts a copy's own 'once' back: the series stays.
    expect((await patch({ choreId: copies[0].id, frequency: 'once' })).status).toBe(200)
    expect(row('rsd1-p1')).toMatchObject({ is_template: 1, frequency: 'weekly' })
    expect(d1.count('Chore', 'recurrence_id = ?', 'rsd1-p1')).toBe(4)

    // Stop the series from the template: pending future copies go, a completed one stays.
    d1.run('UPDATE "Chore" SET status = ?, completed_at = ? WHERE id = ?', 'completed', Date.now(), copies[1].id)
    expect((await patch({ choreId: 'rsd1-p1', frequency: 'once' })).status).toBe(200)
    expect(row('rsd1-p1')).toMatchObject({ is_template: 0, frequency: 'once' })
    expect(d1.all<{ id: string }>('SELECT id FROM "Chore" WHERE recurrence_id = ?', 'rsd1-p1').map((c) => c.id).sort())
      .toEqual(['rsd1-p1', copies[1].id].sort())

    // A stopped series is not extended by a completion or a top-up.
    await complete('rsd1-p1', new Date())
    expect(await topUpD1HouseholdSeries(FAM, new Date(), d1.db)).toBe(0)
    expect(d1.count('Chore', 'recurrence_id = ?', 'rsd1-p1')).toBe(2)

    // Restarting from a copy with apply_to_series continues the same series.
    expect((await patch({ choreId: copies[1].id, frequency: 'weekly', apply_to_series: true })).status).toBe(200)
    expect(row('rsd1-p1')).toMatchObject({ is_template: 1, frequency: 'weekly' })
    expect(row(copies[1].id)).toMatchObject({ frequency: 'once' })
    // Template (today) and the kept copy (+14 days) count; one more (+21) fits.
    expect(d1.count('Chore', 'recurrence_id = ?', 'rsd1-p1')).toBe(3)
  })

  it('DELETE removes one occurrence but protects active and stopped series anchors', async () => {
    weeklyTemplate('rsd1-delete-series', FAM, PARENT, day('2026-10-05'))
    chore('rsd1-delete-copy', { title: 'Bins copy', due_date: day('2026-10-12'), recurrence_id: 'rsd1-delete-series' })

    expect((await del({ choreId: 'rsd1-delete-copy' })).status).toBe(200)
    expect(row('rsd1-delete-copy')).toBeNull()
    expect(row('rsd1-delete-series')).not.toBeNull()

    const active = await json(await del({ choreId: 'rsd1-delete-series' }))
    expect(active.status).toBe(409)
    expect(active.body).toMatchObject({ code: 'RECURRING_SERIES_REQUIRES_STOP' })
    expect(row('rsd1-delete-series')).toMatchObject({ is_template: 1 })

    d1.run('UPDATE "Chore" SET is_template = 0, frequency = ? WHERE id = ?', 'once', 'rsd1-delete-series')
    chore('rsd1-delete-history', { title: 'Bins history', due_date: day('2026-10-19'), recurrence_id: 'rsd1-delete-series', status: 'completed', completed_at: day('2026-10-19') })
    const stopped = await json(await del({ choreId: 'rsd1-delete-series' }))
    expect(stopped.status).toBe(409)
    expect(stopped.body).toMatchObject({ code: 'RECURRING_ANCHOR_RETAINS_HISTORY' })
    expect(row('rsd1-delete-series')).not.toBeNull()
  })

  it('a plain chore that became a series anchor before DELETE commits is not deleted', async () => {
    const id = 'rsd1-delete-race'
    chore(id, { title: 'Becomes a series', due_date: day('2026-10-05') })
    const fired = raceBeforeBatch(async () => {
      d1.run('UPDATE "Chore" SET recurrence_id = ?, is_template = 1, frequency = ? WHERE id = ?', id, 'weekly', id)
      await expandD1RecurringSeries(id, FAM, NOW0, d1.db)
    })
    const res = await json(await del({ choreId: id }))
    expect(fired()).toBe(true)
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'RECURRING_SERIES_REQUIRES_STOP' })
    expect(row(id)).toMatchObject({ is_template: 1 })
    // No copy was orphaned from its anchor.
    expect(d1.count('Chore', 'recurrence_id = ? AND NOT EXISTS (SELECT 1 FROM "Chore" t WHERE t.id = "Chore".recurrence_id)', id)).toBe(0)
  })

  it.each(['delete', 'stop'] as const)('refuses %s after a session-generation change committed before the write', async (action) => {
    const id = 'rsd1-revoked-series'
    weeklyTemplate(id, FAM, PARENT, day('2026-10-05'))
    await expandD1RecurringSeries(id, FAM, NOW0, d1.db)
    const target = action === 'delete' ? copyOn(id, '2026-10-12') : id
    const before = d1.all('SELECT * FROM "Chore" WHERE recurrence_id = ? ORDER BY id', id)
    const fired = raceBeforeBatch(() => d1.run('UPDATE "User" SET token_version = token_version + 1 WHERE id = ?', PARENT))
    const response = action === 'delete' ? await del({ choreId: target }) : await patch({ choreId: target, frequency: 'once' })
    expect(fired()).toBe(true)
    expect(response.status).toBe(401)
    expect(d1.all('SELECT * FROM "Chore" WHERE recurrence_id = ? ORDER BY id', id)).toEqual(before)
  })

  it('stops the current series when a plain chore became an anchor before PATCH committed', async () => {
    const id = 'rsd1-concurrent-anchor'
    chore(id, { title: 'Concurrent anchor', due_date: day('2026-10-05') })
    const fired = raceBeforeBatch(() => {
      d1.run('UPDATE "Chore" SET recurrence_id = ?, is_template = 1, frequency = ?, weekly_days = ? WHERE id = ?', id, 'weekly', '[1]', id)
      chore(`${id}-history`, { title: 'Keep history', due_date: day('2026-10-12'), recurrence_id: id, status: 'completed' })
      chore(`${id}-future`, { title: 'Future pending', due_date: day('2099-01-05'), recurrence_id: id, status: 'pending' })
    })
    const response = await patch({ choreId: id, frequency: 'once' })
    expect(fired()).toBe(true)
    expect(response.status).toBe(200)
    expect(d1.get('SELECT frequency, is_template FROM "Chore" WHERE id = ?', id)).toEqual({ frequency: 'once', is_template: 0 })
    expect(row(`${id}-history`)).not.toBeNull()
    expect(row(`${id}-future`)).toBeNull()
  })

  it('re-checks the actor role committed before DELETE writes', async () => {
    chore('rsd1-stale-delete', { title: 'Stale role', assigned_to: ASSIGNEE, due_date: day('2026-10-05') })
    const fired = raceBeforeBatch(() => d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'teen', PARENT))
    const response = await del({ choreId: 'rsd1-stale-delete' })
    expect(fired()).toBe(true)
    expect([401, 403]).toContain(response.status)
    expect(row('rsd1-stale-delete')).not.toBeNull()

    // A fresh request as the downgraded teen enforces target ownership...
    setCloudflareTestEnv({ DB: d1.db })
    const renewed = await json(await del({ choreId: 'rsd1-stale-delete' }))
    expect(renewed.status).toBe(403)
    expect(row('rsd1-stale-delete')).not.toBeNull()
    // ...but keeps the ordinary assignee path.
    chore('rsd1-assignee-delete', { title: 'Assigned row', due_date: day('2026-10-06') })
    expect((await del({ choreId: 'rsd1-assignee-delete' })).status).toBe(200)
    expect(row('rsd1-assignee-delete')).toBeNull()
  })

  it('POST /api/chores/create writes the chore, its series link and copies together, or nothing', async () => {
    const body = { title: 'Sweep porch', points: 10, assigned_to: PARENT, due_date: '2099-10-05', difficulty: 'easy', frequency: 'weekly' }
    const res = await json(await CREATE(routeRequest('/api/chores/create', { as: PARENT, body })))
    expect(res.status).toBe(200)
    const created = res.body.chore.id as string
    expect(row(created)).toMatchObject({ is_template: 1, recurrence_id: created })
    expect(seriesDays(created)).toEqual(['2099-10-05', '2099-10-12', '2099-10-19', '2099-10-26'])

    // A copy insert fails inside the batch: nothing is left behind (no
    // "weekly" chore that would never repeat).
    d1.run(`CREATE TRIGGER rsd1_copy_failure BEFORE INSERT ON "Chore" WHEN NEW.title = 'Sweep porch again' AND NEW.is_template = 0
      BEGIN SELECT RAISE(ABORT, 'fixture copy failure'); END`)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const failed = await CREATE(routeRequest('/api/chores/create', { as: PARENT, body: { ...body, title: 'Sweep porch again' } }))
      expect(failed.status).toBeGreaterThanOrEqual(500)
      expect(d1.count('Chore', 'family_id = ? AND title = ?', FAM, 'Sweep porch again')).toBe(0)
    } finally {
      jest.restoreAllMocks()
    }
  })
})
