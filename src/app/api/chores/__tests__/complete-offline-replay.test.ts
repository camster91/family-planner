// Offline chore completion (#162, OFFLINE_SYNC.md "chore.complete"):
// POST /api/chores/complete with an Idempotency-Key and the `expected`
// preconditions the kid home queues, on the two-household PostgreSQL harness.
// The fake has no triggers, so a test that changes completion state bumps
// `preparation_epoch` the way the database trigger does.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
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
  it('never awards XP on completion, replayed or not', async () => {
    const xp = db.find('user', 'child-a')!.xp
    await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    await tick('childA', { choreId: 'chore-a', expected: expected() }, K1)
    expect(db.find('user', 'child-a')!.xp).toBe(xp)
  })
})
