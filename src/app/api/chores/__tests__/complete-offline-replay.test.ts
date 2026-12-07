// Offline chore completion (#162, OFFLINE_SYNC.md "chore.complete"):
// POST /api/chores/complete with an Idempotency-Key and the `expected`
// preconditions the kid home queues, on the two-household PostgreSQL harness.
// The fake has no triggers, so a test that changes completion state bumps
// `preparation_epoch` the way the database trigger does.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/prisma', () => ({ prisma: require('@/__tests__/helpers/two-household').fakePrisma }))
jest.mock('@/lib/notifications-server', () => require('@/__tests__/helpers/two-household').notificationsMock)

import { POST as complete } from '../complete/route'
import { db, req, writesTo, fakePrisma, type UserKey } from '@/__tests__/helpers/two-household'
import { idempotencyRuntime } from '@/lib/idempotency'

const K1 = '11111111-1111-4111-8111-111111111111'
const K2 = '22222222-2222-4222-8222-222222222222'
const originalIdempotencyCreate = fakePrisma.idempotencyRecord.create

const expected = (completionEpoch = 0, assignedTo = 'child-a') => ({ assignedTo, completionEpoch })
function tick(as: UserKey, body: Record<string, unknown>, key?: string) {
  return complete(req({ as, method: 'POST', body, headers: key ? { 'Idempotency-Key': key } : {} }))
}
const chore = () => db.find('chore', 'chore-a')!
const receipts = () => db.rows('idempotencyRecord')
const activities = () => writesTo('activity').filter((w) => w.op === 'create')
/** What the Chore trigger does to `preparation_epoch` on a completion-state change. */
function setState(status: string) {
  const row = chore()
  row.status = status
  row.completed_at = status === 'completed' || status === 'verified' ? new Date() : null
  row.preparation_epoch = (row.preparation_epoch ?? 0) + 1
}

beforeEach(() => {
  db.reset()
  chore().preparation_epoch = 0
  idempotencyRuntime.random = () => 0.99
  // Receipt columns are NULL while a request is in flight (as in production).
  jest.spyOn(fakePrisma.idempotencyRecord, 'create').mockImplementation(async (args: any) => {
    const created = await originalIdempotencyCreate(args)
    const record = db.find('idempotencyRecord', String(created.id))
    if (record) {
      record.response_status = null
      record.response_body = null
    }
    return created
  })
})
afterEach(() => jest.restoreAllMocks())

describe('POST /api/chores/complete offline replay', () => {
  it('completes once; the same key replays the first answer and never completes again', async () => {
    const first = await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ success: true, choreId: 'chore-a' })
    expect(chore().status).toBe('completed')
    expect(activities()).toHaveLength(1)
    expect(receipts()).toHaveLength(1)
    expect(receipts()[0]).toMatchObject({ scope: 'user:child-a', family_id: 'family-A', action: 'chore.complete', response_status: 200 })

    // The response was lost; the queue retries with the same key. The chore
    // has moved on (its epoch changed), but the stored answer is replayed.
    const replay = await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    expect(replay.status).toBe(200)
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true')
    expect(await replay.json()).toEqual({ success: true, choreId: 'chore-a' })
    expect(activities()).toHaveLength(1)
    expect(receipts()).toHaveLength(1)
  })

  it('never awards XP on completion, replayed or not', async () => {
    const xp = db.find('user', 'child-a')!.xp
    await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    expect(db.find('user', 'child-a')!.xp).toBe(xp)
  })

  it('a key reused for a different chore request is refused (422, final)', async () => {
    await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    const reused = await tick('childA', { choreId: 'chore-a', expected: expected(5) }, K1)
    expect(reused.status).toBe(422)
    expect((await reused.json()).error.code).toBe('IDEMPOTENCY_KEY_REUSED')
  })

  it('refuses a tick queued before an Undo or a send-back (409, nothing written, no receipt)', async () => {
    setState('completed')
    setState('pending') // undone, or sent back by a parent
    const res = await tick('childA', { choreId: 'chore-a', expected: expected(0) }, K1)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatchObject({ code: 'CHORE_CHANGED_SINCE_QUEUED', retryable: false })
    expect(chore().status).toBe('pending')
    expect(activities()).toHaveLength(0)
    expect(receipts()).toHaveLength(0)
  })

  it('refuses a tick queued before a reassignment (409)', async () => {
    chore().assigned_to = 'teen-a'
    const res = await tick('childA', { choreId: 'chore-a', expected: expected(0) }, K1)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('CHORE_REASSIGNED')
    expect(chore().status).toBe('pending')
    expect(receipts()).toHaveLength(0)
  })

  it('a tick queued before a deletion gets 404 (final)', async () => {
    db.rows('chore').splice(db.rows('chore').indexOf(chore()), 1)
    const res = await tick('childA', { choreId: 'chore-a', expected: expected(0) }, K1)
    expect(res.status).toBe(404)
    expect(receipts()).toHaveLength(0)
  })

  it('done by someone else meanwhile: the tick is satisfied (200 alreadyCompleted), not redone', async () => {
    setState('completed')
    const res = await tick('childA', { choreId: 'chore-a', expected: expected(0) }, K2)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, alreadyCompleted: true })
    expect(activities()).toHaveLength(0)
    expect(receipts()[0]).toMatchObject({ response_status: 200 })
  })

  it('another household cannot complete through the queue either', async () => {
    const res = await tick('parentB', { choreId: 'chore-a', expected: expected(0) }, K1)
    expect(res.status).toBe(403)
    expect(chore().status).toBe('pending')
    expect(receipts()).toHaveLength(0)
  })

  it('without a key and preconditions the route behaves exactly as before', async () => {
    const res = await tick('childA', { choreId: 'chore-a' })
    expect(await res.json()).toEqual({ success: true, choreId: 'chore-a' })
    expect(receipts()).toHaveLength(0)
    const again = await tick('childA', { choreId: 'chore-a' })
    expect(await again.json()).toEqual({ success: true, alreadyCompleted: true })
  })

  it('rejects malformed preconditions and keys', async () => {
    expect((await tick('childA', { choreId: 'chore-a', expected: { assignedTo: 'child-a' } }, K1)).status).toBe(400)
    expect((await tick('childA', { choreId: 'chore-a', expected: { ...expected(), extra: 1 } }, K1)).status).toBe(400)
    expect((await tick('childA', { choreId: 'chore-a' }, 'short')).status).toBe(400)
    expect(chore().status).toBe('pending')
  })
})
