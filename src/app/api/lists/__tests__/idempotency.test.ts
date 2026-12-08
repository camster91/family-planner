// Offline sync proof action (#162): PATCH /api/lists/items/update with an
// Idempotency-Key, on the two-household harness.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/feature-gate-server', () => ({ featureGate: async () => null }))

import { PATCH as updateItem } from '../items/update/route'
import { db, req, writesTo, expectDenied, FOREIGN, fakePrisma, type UserKey } from '@/__tests__/helpers/two-household'
import { idempotencyRuntime } from '@/lib/idempotency'

const K1 = '11111111-1111-4111-8111-111111111111'
const K2 = '22222222-2222-4222-8222-222222222222'

function tick(as: UserKey | null, body: Record<string, unknown>, key?: string) {
  return updateItem(req({ as, method: 'PATCH', body, headers: key ? { 'Idempotency-Key': key } : {} }))
}

const item = (id: string) => db.find('listItem', id)!
const records = () => db.rows('idempotencyRecord')
const originalIdempotencyCreate = fakePrisma.idempotencyRecord.create

describe('list item tick with Idempotency-Key', () => {
  beforeEach(() => {
    db.reset()
    idempotencyRuntime.random = () => 0.99
    // The production receipt columns are nullable and default to NULL while a
    // request is in flight.  Normalize this older shared fixture so the
    // canonical list writer does not mistake `undefined` for a finished row.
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
  it('a signed-out caller cannot replay: 401 and no record is read or written', async () => {
    await tick('parentA', { itemId: 'item-a', checked: true }, K1)
    const before = db.writes.length
    const res = await tick(null, { itemId: 'item-a', checked: true }, K1)
    expect(res.status).toBe(401)
    expect(res.headers.get('Idempotency-Replayed')).toBeNull()
    expect(db.writes).toHaveLength(before)
  })
})
