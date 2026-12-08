// Offline sync proof action (#162) on D1: PATCH /api/lists/items/update with
// an Idempotency-Key. A signed-out caller presenting a key a member already
// used cannot replay the stored response or touch the receipt.
import { routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { snapshotRows } from '@/__tests__/helpers/d1-harness'
import { PATCH as updateItem } from '../items/update/route'

const K1 = '11111111-1111-4111-8111-111111111111'
const FAM = 'lidemd1-family'
const PARENT = 'lidemd1-parent'
const LIST = 'lidemd1-list'
const ITEM = 'lidemd1-item'

function tick(as: string | null, body: Record<string, unknown>, key?: string) {
  return updateItem(routeRequest('/api/lists/items/update', { as, method: 'PATCH', body, headers: key ? { 'Idempotency-Key': key } : {} }))
}

describe('list item tick with Idempotency-Key on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: PARENT, role: 'parent' }] })
    d1.insert('List', { id: LIST, family_id: FAM, name: 'Groceries', type: 'grocery', created_by: PARENT })
    d1.insert('ListItem', { id: ITEM, list_id: LIST, content: 'Milk', added_by: PARENT })
  })

  it('a signed-out caller cannot replay: 401 and no record is read or written', async () => {
    const first = await tick(PARENT, { itemId: ITEM, checked: true }, K1)
    expect(first.status).toBe(200)
    expect(d1.count('IdempotencyRecord', 'key = ?', K1)).toBe(1)
    expect(d1.get('SELECT checked FROM "ListItem" WHERE id = ?', ITEM)).toEqual({ checked: 1 })

    const before = snapshotRows(d1)
    const res = await tick(null, { itemId: ITEM, checked: true }, K1)
    expect(res.status).toBe(401)
    expect(res.headers.get('Idempotency-Replayed')).toBeNull()
    expect(snapshotRows(d1)).toEqual(before)
  })
})
