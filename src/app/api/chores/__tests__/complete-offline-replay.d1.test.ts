// Offline chore completion (#162, OFFLINE_SYNC.md "chore.complete") on the D1
// harness: POST /api/chores/complete with an Idempotency-Key and the
// `expected` preconditions the kid home queues. The real Chore trigger bumps
// `preparation_epoch` on a completion-state change.

jest.mock('@/lib/notifications-server', () => ({
  notificationServiceServer: { sendNotification: jest.fn(async () => undefined), notifyChoreAssignment: async () => undefined },
}))

import { routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { idempotencyRuntime } from '@/lib/idempotency'
import { POST as complete } from '../complete/route'

const K1 = '11111111-1111-4111-8111-111111111111'

const expected = (completionEpoch = 0, assignedTo = 'child-a') => ({ assignedTo, completionEpoch })

describe('POST /api/chores/complete offline replay', () => {
  const d1 = useD1()

  function tick(as: string, body: Record<string, unknown>, key?: string) {
    return complete(routeRequest('/api/chores/complete', { as, method: 'POST', body, headers: key ? { 'Idempotency-Key': key } : {} }))
  }
  const xp = (id: string) => d1.get<{ xp: number }>('SELECT xp FROM "User" WHERE id = ?', id)!.xp

  beforeEach(() => {
    idempotencyRuntime.random = () => 0.99
    d1.seed.household({ id: 'family-A', members: [{ id: 'parent-a', role: 'parent' }, { id: 'child-a', role: 'child', xp: 40 }] })
    d1.seed.household({ id: 'family-B', members: [{ id: 'parent-b', role: 'parent' }] })
    d1.insert('Chore', {
      id: 'chore-a', family_id: 'family-A', title: 'Dishes', assigned_to: 'child-a', created_by: 'parent-a',
      due_date: new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z'),
    })
  })

  it('never awards XP on completion, replayed or not', async () => {
    const first = await tick('child-a', { choreId: 'chore-a', expected: expected() }, K1)
    expect(first.status).toBe(200)
    const again = await tick('child-a', { choreId: 'chore-a', expected: expected() }, K1)
    expect(again.status).toBe(200)
    expect(again.headers.get('Idempotency-Replayed')).toBe('true')
    expect(d1.get('SELECT status FROM "Chore" WHERE id = ?', 'chore-a')).toEqual({ status: 'completed' })
    expect(d1.count('IdempotencyRecord', 'key = ?', K1)).toBe(1)
    expect(xp('child-a')).toBe(40)
  })
})
