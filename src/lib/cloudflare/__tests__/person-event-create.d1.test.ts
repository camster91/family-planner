// Atomic event/receipt behaviour on D1 (#472; ported from the PostgreSQL
// src/lib/__tests__/person-event-create.integration.test.ts). The D1 twin of
// createPersonEvent + withIdempotency is mutateD1Event: the event, its
// activity and the completed receipt commit in one native batch.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { hashIdempotentRequest } from '@/lib/idempotency-hash'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { D1EventReceiptError, mutateD1Event } from '../event-mutations'

const family = 'event-replay-d1-family'
const otherFamily = 'event-replay-d1-other'
const user = 'event-replay-d1-user'
const input = { title: 'Synthetic event', start_time: '2026-11-01T06:30:00.000Z', event_type: 'other' as const }
const actor = { familyId: family, userId: user, name: 'Test parent', generation: 0, role: 'parent' }
const key = 'event-create-stable-key-20261010'
const create = { kind: 'create' as const, input }

describe('mutateD1Event create replay integrity', () => {
  let d1: SqliteD1
  const run = (body = input, k: string | null = key) => mutateD1Event(actor, { kind: 'create', input: body }, k, { database: d1.db })
  const events = () => d1.count('Event', 'family_id = ?', family)
  const activities = () => d1.count('Activity', 'family_id = ?', family)

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: family, name: 'Synthetic replay tests', invite_code: family },
      { id: otherFamily, name: 'Other household', invite_code: otherFamily },
    ])
    d1.insert('User', { id: user, email: 'event-replay@example.test', name: actor.name, role: 'parent', family_id: family })
  })
  afterEach(() => d1.sql.close())

  it('replays the committed event after a lost response with one event and one activity', async () => {
    const first = await run()
    const retry = await run()
    expect(retry.replayed).toBe(true)
    expect(retry.body).toEqual(first.body)
    expect(events()).toBe(1)
    expect(activities()).toBe(1)
  })

  it('converges overlapping same-key creates on one committed effect', async () => {
    // D1 has no row locks: the guard is the batch's NOT EXISTS receipt check.
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => mutateD1Event(actor, create, key, { database: d1.db })))
    const fulfilled = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    expect(fulfilled.filter((r) => r.created)).toHaveLength(1)
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(D1EventReceiptError)
    expect(events()).toBe(1)
    expect(activities()).toBe(1)
  })

  it('refuses changed payload using the existing canonical replay conflict code', async () => {
    await run()
    await expect(run({ ...input, title: 'Changed event' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' })
    expect(events()).toBe(1)
  })

  it('never exposes a receipt to a changed household', async () => {
    await run()
    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', otherFamily, user)
    await expect(mutateD1Event({ ...actor, familyId: otherFamily }, create, key, { database: d1.db })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' })
    expect(d1.count('Event', 'family_id = ?', otherFamily)).toBe(0)
  })

  it('refuses a fresh in-progress receipt without writing', async () => {
    d1.insert('IdempotencyRecord', {
      id: 'pending-receipt', scope: `user:${user}`, key, family_id: family, user_id: user, action: 'event.create',
      request_hash: hashIdempotentRequest('event.create', input), expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    })
    await expect(run()).rejects.toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS' })
    expect(events()).toBe(0)
  })

  it('rolls back the event and activity when receipt completion fails', async () => {
    // The completed receipt is written in the same batch as the event; make
    // that write fail and the whole batch must roll back.
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'completion write failed'); END`)
    await expect(run()).rejects.toThrow('completion write failed')
    expect(events()).toBe(0)
    expect(activities()).toBe(0)
  })

  it('replays without resurrecting an event subsequently deleted', async () => {
    const saved = await run()
    d1.run('DELETE FROM "Event" WHERE id = ?', (saved.body as { event: { id: string } }).event.id)
    expect((await run()).body).toEqual(saved.body)
    expect(events()).toBe(0)
  })

  it('keeps deliberate legacy requests distinct', async () => {
    await run(input, null)
    await run(input, null)
    expect(events()).toBe(2)
  })
})
