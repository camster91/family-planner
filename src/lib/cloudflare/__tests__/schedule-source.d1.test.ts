// Canonical event material versions and compared moves on D1 (ported from the
// PostgreSQL src/lib/calendar-planning/__tests__/schedule-source.integration.test.ts).
// On D1 the guarantees are the 0009 Event triggers (material epoch advance,
// immutable insertion generation, bounded epochs) and the captured-source
// witnesses that writeD1ScheduleMove re-checks inside its effect batch, so a
// source that changed after the preview is refused with no move and no receipt.
import { useD1 } from '@/__tests__/helpers/d1-harness'
import {
  planScheduleReview,
  previewScheduleMove,
  type ScheduleReviewQuery,
} from '@/lib/calendar-planning/conflict-review'
import { captureD1ScheduleSource, readD1ScheduleSnapshot } from '../schedule-source'
import { writeD1ScheduleMove } from '../schedule-write'

const family = 'schedule-d1-family'
const otherFamily = 'schedule-d1-family-2'
const parent = 'schedule-d1-parent'
const foreignParent = 'schedule-d1-parent-2'
const NOW = new Date('2026-10-20T06:00:00Z')
const actor = { userId: parent, familyId: family, tokenVersion: 0 }
const FLAGS = ['FAMILY_SCHEDULE_REVIEW_READY', 'QUEUE_OWNER_RECOVERY_ENABLED', 'QUEUE_OWNER_RECOVERY_ROLLBACK_READY']

describe('canonical event material versions and compared moves on D1', () => {
  const d1 = useD1()
  const previous = FLAGS.map((k) => process.env[k])
  beforeAll(() => FLAGS.forEach((k) => (process.env[k] = '1')))
  afterAll(() => FLAGS.forEach((k, i) => (previous[i] === undefined ? delete process.env[k] : (process.env[k] = previous[i]))))

  beforeEach(() => {
    d1.seed.household({ id: family, features: { calendar: true }, members: [{ id: parent, role: 'parent' }] })
    d1.seed.household({ id: otherFamily, features: { calendar: true }, members: [{ id: foreignParent, role: 'parent' }] })
  })

  let n = 0
  function create(id = `schedule-d1-event-${++n}`, familyId = family, start = '2026-10-20T10:00:00Z', end = '2026-10-20T11:00:00Z') {
    d1.insert('Event', {
      id, family_id: familyId, created_by: familyId === family ? parent : foreignParent,
      title: 'Fixture event', start_time: Date.parse(start), end_time: Date.parse(end),
    })
    return id
  }
  const version = (id: string) =>
    d1.get<{ generation: string; epoch: number }>('SELECT schedule_generation AS generation, schedule_epoch AS epoch FROM "Event" WHERE id = ?', id)!
  const scopeFor = (targetId: string) => ({
    targetId, range: { start: '2026-10-20T00:00:00Z', end: '2026-10-21T00:00:00Z' }, timeZone: 'UTC',
  })
  async function token(id: string) {
    const { snapshot } = await readD1ScheduleSnapshot(actor, scopeFor(id), d1.db, NOW)
    return snapshot.events.find((e) => e.id === id)!.sourceToken
  }
  /** Preview a move of `id` into a free slot, exactly as the review UI does. */
  async function intent(id: string) {
    const { snapshot } = await readD1ScheduleSnapshot(actor, scopeFor(id), d1.db, NOW)
    const query: ScheduleReviewQuery = {
      protocol: 'herewoven.schedule-review.v1',
      owner: snapshot.owner,
      range: snapshot.range,
      timeZone: 'UTC',
      snapshotToken: snapshot.snapshotToken,
      target: { id, sourceToken: snapshot.events.find((e) => e.id === id)!.sourceToken },
      buffers: { preparation: 0, travelBefore: 0, travelAfter: 0 },
      otherBuffers: [],
      windows: [{ start: '2026-10-20T12:00:00Z', end: '2026-10-20T18:00:00Z' }],
      gridMinutes: 15,
    }
    const plan = planScheduleReview(snapshot, query, NOW)
    expect(plan.canApply && plan.alternatives.length).toBeTruthy()
    return previewScheduleMove(snapshot, query, plan.alternatives[0], NOW)
  }
  let k = 0
  const move = (command: unknown) => writeD1ScheduleMove(actor, command, `schedule_d1_move_${String(++k).padStart(4, '0')}`, d1.db, NOW)
  const startOf = (id: string) => d1.get<{ start_time: number }>('SELECT start_time FROM "Event" WHERE id = ?', id)!.start_time
  const receipts = () => d1.count('IdempotencyRecord', 'family_id = ?', family)

  it('advances through material away/back edits but not a technical updated_at alone', async () => {
    const id = create()
    const initial = version(id)
    const initialToken = await token(id)
    d1.run('UPDATE "Event" SET title = ? WHERE id = ?', 'Changed', id)
    d1.run('UPDATE "Event" SET title = ? WHERE id = ?', 'Fixture event', id)
    expect(version(id).epoch).toBe(initial.epoch + 2)
    const restoredToken = await token(id)
    expect(restoredToken).not.toBe(initialToken)
    d1.run('UPDATE "Event" SET updated_at = ? WHERE id = ?', Date.now() + 1000, id)
    expect(version(id).epoch).toBe(initial.epoch + 2)
    expect(await token(id)).toBe(restoredToken)
  })

  it('refuses an insertion-identity rewrite and gives a recreated ID a new identity', () => {
    const id = create()
    const initial = version(id)
    // SQLite cannot rewrite NEW, so the guard trigger refuses instead of preserving.
    expect(() => d1.run('UPDATE "Event" SET schedule_generation = ? WHERE id = ?', 'forged-generation', id)).toThrow(/identity or epoch/)
    expect(() => d1.run('UPDATE "Event" SET schedule_epoch = ? WHERE id = ?', initial.epoch - 1, id)).toThrow(/identity or epoch/)
    expect(version(id)).toEqual(initial)
    d1.run('DELETE FROM "Event" WHERE id = ?', id)
    create(id)
    expect(version(id).generation).not.toBe(initial.generation)
  })

  it('rejects a compared-range event inserted after the preview, while a foreign event is irrelevant', async () => {
    const id = create()
    const before = await intent(id)
    create(undefined, otherFamily)
    await expect(move(before)).resolves.toMatchObject({ status: 200 })
    expect(startOf(id)).toBe(Date.parse(before.start))

    // A phantom conflict inserted after capture fails the witness batch itself.
    const current = await intent(id)
    const capture = await captureD1ScheduleSource(actor, scopeFor(id), d1.db, NOW)
    create(undefined, family, '2026-10-20T16:00:00Z', '2026-10-20T17:00:00Z')
    await expect(d1.db.batch(capture.checks(d1.db))).rejects.toThrow()
    const receiptsBefore = receipts()
    await expect(move(current)).rejects.toMatchObject({ code: 'STALE' })
    expect(startOf(id)).toBe(Date.parse(before.start))
    expect(receipts()).toBe(receiptsBefore)
  })

  it('refuses deleted or changed-away/back blockers and moves once sources are unchanged', async () => {
    const id = create()
    const blocker = create(undefined, family, '2026-10-20T08:00:00Z', '2026-10-20T09:00:00Z')
    const before = await intent(id)
    d1.run('UPDATE "Event" SET title = ? WHERE id = ?', 'Changed blocker', blocker)
    d1.run('UPDATE "Event" SET title = ? WHERE id = ?', 'Fixture event', blocker)
    await expect(move(before)).rejects.toMatchObject({ code: 'STALE' })
    const refreshed = await intent(id)
    d1.run('DELETE FROM "Event" WHERE id = ?', blocker)
    await expect(move(refreshed)).rejects.toMatchObject({ code: 'STALE' })
    expect(startOf(id)).toBe(Date.parse('2026-10-20T10:00:00Z'))
    expect(receipts()).toBe(0)

    const fresh = await intent(id)
    await expect(move(fresh)).resolves.toMatchObject({ status: 200 })
    expect(startOf(id)).toBe(Date.parse(fresh.start))
    expect(d1.count('Activity', 'family_id = ? AND type = ?', family, 'schedule_changed')).toBe(1)
  })

  it('rejects a newly configured source between preview and the move', async () => {
    const id = create()
    const before = await intent(id)
    d1.insert('CalendarSubscription', { id: 'schedule-d1-source', family_id: family, created_by: parent, name: 'Isolated source fixture', url_enc: 'fixture-not-a-live-credential' })
    await expect(move(before)).rejects.toMatchObject({ code: 'STALE' })
    expect(startOf(id)).toBe(Date.parse('2026-10-20T10:00:00Z'))
    expect(receipts()).toBe(0)
  })

  it('does not reveal a foreign target and holds saturated epochs while ordinary edits remain possible', async () => {
    const foreign = create(undefined, otherFamily)
    await expect(readD1ScheduleSnapshot(actor, scopeFor(foreign), d1.db, NOW)).rejects.toMatchObject({ code: 'MISSING' })
    const id = create()
    d1.run('UPDATE "Event" SET schedule_epoch = 2147483647 WHERE id = ?', id)
    expect(() => d1.run('UPDATE "Event" SET schedule_epoch = 2147483648 WHERE id = ?', id)).toThrow(/identity or epoch/)
    d1.run('UPDATE "Event" SET title = ? WHERE id = ?', 'Ordinary edit', id)
    expect(d1.get('SELECT title, schedule_epoch AS epoch FROM "Event" WHERE id = ?', id)).toEqual({ title: 'Ordinary edit', epoch: 2147483647 })
  })
})
