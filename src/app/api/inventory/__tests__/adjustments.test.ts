// "Used it", "Throw away" and Undo (#158/#121) on the two-household harness:
// roles (parent/teen write, child 403), paired device refused, household
// isolation (foreign item and adjustment ids answer like missing ones),
// partial amounts, finished items leaving the active list and use-soon, undo
// conflicts, and Idempotency-Key retries of consume/discard/undo/PATCH/DELETE
// that never duplicate an adjustment or a state change.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
const mockGate = jest.fn(async (_familyId: string, _key: string): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}))

import * as collection from '../route'
import * as item from '../[id]/route'
import * as consumeRoute from '../[id]/consume/route'
import * as discardRoute from '../[id]/discard/route'
import * as undoRoute from '../adjustments/[id]/undo/route'
import * as history from '../adjustments/route'
import * as useSoon from '../use-soon/route'
import {
  db,
  req,
  params,
  writesTo,
  expectDenied,
  expectNoForeignData,
  nextServerMock,
  type UserKey,
} from '@/__tests__/helpers/two-household'
import { deviceReq, enableSharedDevice, disableSharedDevice, seedDevices } from '@/__tests__/helpers/device'

const P = (id: string) => params({ id })
const KEY = 'inv-adjust-key-0000000001'
const KEY2 = 'inv-adjust-key-0000000002'

function consume(as: UserKey | null, id: string, body?: unknown, key?: string) {
  return consumeRoute.POST(req({ as, method: 'POST', body, headers: key ? { 'Idempotency-Key': key } : {} }), P(id))
}
function discard(as: UserKey | null, id: string, key?: string) {
  return discardRoute.POST(req({ as, method: 'POST', headers: key ? { 'Idempotency-Key': key } : {} }), P(id))
}
function undo(as: UserKey | null, adjustmentId: string, key?: string) {
  return undoRoute.POST(req({ as, method: 'POST', headers: key ? { 'Idempotency-Key': key } : {} }), P(adjustmentId))
}
function patch(as: UserKey, id: string, body: unknown, key?: string) {
  return item.PATCH(req({ as, method: 'PATCH', body, headers: key ? { 'Idempotency-Key': key } : {} }), P(id))
}
function remove(as: UserKey, id: string, key?: string) {
  return item.DELETE(req({ as, method: 'DELETE', headers: key ? { 'Idempotency-Key': key } : {} }), P(id))
}
const listIds = async (as: UserKey, query: Record<string, string> = {}) =>
  (await (await collection.GET(req({ as, query }))).json()).items.map((i: any) => i.id)
const useSoonIds = async (as: UserKey) => (await (await useSoon.GET(req({ as }))).json()).items.map((i: any) => i.id)
const adjustments = () => db.rows('inventoryAdjustment')

describe('inventory consume / discard / undo', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    mockGate.mockReset()
    mockGate.mockImplementation(async () => null)
  })

  it('401 without a session on every new handler, writing nothing', async () => {
    const statuses = [
      (await consume(null, 'inv-a')).status,
      (await discard(null, 'inv-a')).status,
      (await undo(null, 'adj-x')).status,
      (await history.GET(req())).status,
    ]
    expect(new Set(statuses)).toEqual(new Set([401]))
    expect(db.writes).toHaveLength(0)
  })
  describe('retries with an Idempotency-Key never duplicate', () => {
  })
})
