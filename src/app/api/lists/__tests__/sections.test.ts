// Grocery store sections (#273) on the two-household fake: the resolved
// `section` on list item DTOs, "Move to…" (PATCH /api/lists/items/section),
// the per-list switch (PATCH /api/lists/section-sort), walking-order trips
// recorded by ticks, roles, the shared-device refusal and household
// isolation of overrides. The Postgres upsert/uniqueness lives in
// sections.integration.test.ts.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
const mockGate = jest.fn(async (_familyId: string, _key: string): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}))

import { GET as getItems } from '../items/route'
import { POST as createItem } from '../items/create/route'
import { PATCH as updateItem } from '../items/update/route'
import { PATCH as moveItem } from '../items/section/route'
import { PATCH as sectionSort } from '../section-sort/route'
import {
  db,
  req,
  writesTo,
  expectNoForeignData,
  nextServerMock,
  FAMILY_A,
  FAMILY_B,
  fakePrisma,
  type UserKey,
} from '@/__tests__/helpers/two-household'
import { hashDeviceToken } from '@/lib/device-session'
import { GROCERY_SECTIONS } from '@/lib/grocery-sections'
import { SHOPPING_SESSION_GAP_MS } from '@/lib/grocery-section-store'

const T0 = new Date('2026-09-01T00:00:00Z')

function move(as: UserKey | null, body: unknown) {
  return moveItem(req({ as, method: 'PATCH', body }))
}
function sort(as: UserKey | null, body: unknown) {
  return sectionSort(req({ as, method: 'PATCH', body }))
}
async function items(as: UserKey, listId = 'list-a') {
  const res = await getItems(req({ as, query: { listId } }))
  expect(res.status).toBe(200)
  return res.json()
}
function addRow(id: string, listId: string, content: string, extra: Record<string, unknown> = {}) {
  db.rows('listItem').push({
    id, list_id: listId, content, quantity: 1, category: null, notes: null, checked: false,
    checked_by: null, checked_at: null, added_by: listId === 'list-a' ? 'parent-a' : 'parent-b',
    position: 10, created_at: T0, ingredient_id: null, ...extra,
  })
}

describe('grocery store sections (#273)', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    mockGate.mockReset()
    mockGate.mockImplementation(async () => null)
    // A todo list in household A, to prove sections stay off it.
    db.rows('list').push({
      id: 'todo-a', family_id: FAMILY_A, name: 'Weekend', type: 'todo', description: null,
      created_by: 'parent-a', created_at: T0, updated_at: T0,
    })
    addRow('todo-item', 'todo-a', 'Buy milk')
  })

  afterEach(() => {
    delete process.env.SHARED_DEVICE_ENABLED
  })

  it('returns 401 to an unauthenticated caller on both new routes, writing nothing', async () => {
    expect((await move(null, { itemId: 'item-a', section: 'household' })).status).toBe(401)
    expect((await sort(null, { listId: 'list-a', sortBySection: false })).status).toBe(401)
    expect(db.writes).toHaveLength(0)
  })
})

describe('walking order: ticks record shopping trips (#273)', () => {
  function tick(as: UserKey, itemId: string, checked = true) {
    return updateItem(req({ as, method: 'PATCH', body: { itemId, checked } }))
  }
  const trips = (familyId = FAMILY_A) => db.rows('groceryShoppingSession').filter((s) => s.family_id === familyId)

  beforeEach(() => {
    db.reset()
    mockGate.mockImplementation(async () => null)
    addRow('bananas', 'list-a', 'Bananas')
    addRow('soap', 'list-a', 'Dish soap')
    addRow('bananas-2', 'list-a', 'Apples')
  })
})
