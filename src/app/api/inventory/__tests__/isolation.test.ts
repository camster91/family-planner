import * as historyRead from '../adjustments/route'
import { inventoryReadScopeValue, INVENTORY_READ_SCOPE_HEADER } from '@/lib/inventory-read-scope'
// /api/inventory/** (#263): two households, roles (parent/teen write, child
// read), the `inventory` feature gate (plus `meals` for "what can I cook"),
// foreign ids answered like missing ones, and no cross-household ingredient
// links.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
const mockGate = jest.fn(async (_familyId: string, _key: string): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}))

import * as collection from '../route'
import * as item from '../[id]/route'
import * as useSoon from '../use-soon/route'
import * as cook from '../cook/route'
import { getCookSuggestions } from '@/lib/inventory'
import {
  db,
  req,
  params,
  writesTo,
  expectDenied,
  expectNoForeignData,
  nextServerMock,
  FOREIGN,
  fakePrisma,
  type UserKey,
} from '@/__tests__/helpers/two-household'

const P = (id: string) => params({ id })
const utcToday = () => new Date().toISOString().slice(0, 10)
const utcPlus = (n: number) => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function create(as: UserKey | null, body: unknown, query: Record<string, string> = {}) {
  return collection.POST(req({ as, method: 'POST', body, query }))
}
function patch(as: UserKey | null, id: string, body: unknown) {
  return item.PATCH(req({ as, method: 'PATCH', body }), P(id))
}
function remove(as: UserKey | null, id: string) {
  return item.DELETE(req({ as, method: 'DELETE' }), P(id))
}
function list(as: UserKey | null, query: Record<string, string> = {}) {
  return collection.GET(req({ as, query }))
}

describe('inventory — two households, roles and gates', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    mockGate.mockReset()
    mockGate.mockImplementation(async () => null)
  })

  it('returns 401 to an unauthenticated caller on every handler, writing nothing', async () => {
    const statuses = [
      (await list(null)).status,
      (await create(null, { name: 'x' })).status,
      (await item.GET(req(), P('inv-a'))).status,
      (await patch(null, 'inv-a', { name: 'x' })).status,
      (await remove(null, 'inv-a')).status,
      (await useSoon.GET(req())).status,
      (await cook.GET(req())).status,
    ]
    expect(new Set(statuses)).toEqual(new Set([401]))
    expect(db.writes).toHaveLength(0)
  })
})
