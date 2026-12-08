// POST /api/calendar/import-suggestions/commit and /undo on D1 (#270, #277;
// ported from the PostgreSQL commit.integration.test.ts): the receipt replay
// (and a concurrent double submit creating one batch), and that the signed
// undo removes only that import, never a hand-made event or another
// household's rows. Real routes, real signed sessions, real D1 migrations.
//
// The Postgres "crash takeover finds the committed batch by the activity
// metadata" case has no D1 equivalent: the D1 batch commits the events and the
// completed receipt together, so there is no committed-but-unreceipted state.
// Its D1 counterpart here is "a failed batch leaves no events and no receipt".
import { json, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { POST as commit } from '../commit/route'
import { POST as undo } from '../undo/route'

const FAM = 'eid1-family'
const FAM2 = 'eid1-family-2'
const PARENT = 'eid1-parent'
const TEEN = 'eid1-teen'
const OTHER = 'eid1-other'
const EVENTS = [
  { title: 'EIINT Picture day', start_time: '2026-10-02T04:00:00.000Z', end_time: '2026-10-03T03:59:00.000Z' },
  { title: 'EIINT Bake sale', start_time: '2026-10-09T19:30:00.000Z', end_time: '2026-10-09T21:00:00.000Z', location: 'Gym' },
]

describe('event import commit and undo on D1', () => {
  const d1 = useD1()
  let keySeq = 0
  const newKey = () => `eid1-key-${(keySeq++).toString().padStart(6, '0')}-abcdef`
  const request = (as: string, body: unknown, key?: string) =>
    routeRequest('/api/test', { as, body, headers: key ? { 'Idempotency-Key': key } : undefined })
  const count = (family = FAM) => d1.count('Event', "family_id = ? AND title LIKE 'EIINT%'", family)

  beforeEach(() => {
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: 'parent', name: 'P' }, { id: TEEN, role: 'teen', name: 'T' }] })
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: 'parent', name: 'O' }] })
  })

  it('creates the batch once, replays a retry and converges a concurrent double submit', async () => {
    const key = newKey()
    const first = await commit(request(TEEN, { events: EVENTS }, key))
    expect(first.status).toBe(201)
    const body = (await json(first)).body
    expect(count()).toBe(2)
    const rows = d1.all<{ title: string; created_by: string; family_id: string; location: string | null }>(
      `SELECT title, created_by, family_id, location FROM "Event" WHERE id IN (${body.eventIds.map(() => '?').join(',')}) ORDER BY start_time`,
      ...body.eventIds,
    )
    expect(rows.map((r) => [r.title, r.created_by, r.family_id, r.location])).toEqual([
      ['EIINT Picture day', TEEN, FAM, null],
      ['EIINT Bake sale', TEEN, FAM, 'Gym'],
    ])
    const replay = await commit(request(TEEN, { events: EVENTS }, key))
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true')
    expect((await json(replay)).body).toEqual(body)
    expect(count()).toBe(2)

    const both = newKey()
    const results = await Promise.all([commit(request(TEEN, { events: EVENTS }, both)), commit(request(TEEN, { events: EVENTS }, both))])
    expect(results.map((r) => r.status)).toContain(201)
    expect(count()).toBe(4)
  })

  it('a failed batch leaves no events and no receipt, and the retry then commits once', async () => {
    const key = newKey()
    d1.sql.exec(`CREATE TRIGGER eid1_fail BEFORE INSERT ON "Event" WHEN NEW.title = 'EIINT Bake sale' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const failed = await commit(request(TEEN, { events: EVENTS }, key))
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect(count()).toBe(0)
    expect(d1.count('IdempotencyRecord', 'key = ?', key)).toBe(0)
    d1.sql.exec('DROP TRIGGER eid1_fail')
    const retry = await commit(request(TEEN, { events: EVENTS }, key))
    expect(retry.status).toBe(201)
    expect(count()).toBe(2)
    jest.restoreAllMocks()
  })

  it('undo removes exactly that import, never a hand-made event or another household', async () => {
    d1.insert('Event', { id: 'eid1-hand', family_id: FAM, title: 'EIINT by hand', start_time: new Date(), end_time: new Date(), created_by: TEEN })
    const theirs = (await json(await commit(request(OTHER, { events: EVENTS }, newKey())))).body
    const mine = (await json(await commit(request(TEEN, { events: EVENTS }, newKey())))).body

    // Another household's token is refused, and nothing of theirs moves.
    expect((await undo(request(PARENT, { token: theirs.undoToken }))).status).toBe(403)
    // The parent cannot use the teen's token either.
    expect((await undo(request(PARENT, { token: mine.undoToken }))).status).toBe(403)

    const res = await undo(request(TEEN, { token: mine.undoToken }))
    expect((await json(res)).body).toEqual({ removedCount: 2 })
    const inList = (ids: string[]) => `id IN (${ids.map(() => '?').join(',')})`
    expect(d1.count('Event', inList(mine.eventIds), ...mine.eventIds)).toBe(0)
    expect(d1.count('Event', 'id = ?', 'eid1-hand')).toBe(1)
    expect(d1.count('Event', inList(theirs.eventIds), ...theirs.eventIds)).toBe(2)
    expect((await json(await undo(request(TEEN, { token: mine.undoToken })))).body).toEqual({ removedCount: 0 })
  })
})
