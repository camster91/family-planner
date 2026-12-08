// Private food recognition plus canonical stock on D1 (ported from the
// PostgreSQL food-product-intake.integration.test.ts, retire-postgres step 3):
// `intakeD1Inventory` stores a household-private FoodProduct correction with
// the item, keeps separate lots, never touches another household's product,
// and refuses a stale changed correction before creating stock.
import crypto from 'node:crypto'
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { inventoryIntakeInput } from '@/lib/inventory-intake-contract'
import { intakeD1Inventory } from '../inventory'

const family = 'fx-food-family', other = 'fx-food-other', user = 'fx-food-parent'
const actor = { userId: user, familyId: family, role: 'parent', generation: 0 }
const barcode = '00036000291452'
const body = () =>
  inventoryIntakeInput.parse({
    protocol: 'herewoven.inventory-intake.v1',
    expected_user_id: user,
    expected_family_id: family,
    issued_at: new Date().toISOString(),
    item: { name: 'Our beans', amount: 2, unit: 'packages', location: 'pantry' },
    product: { barcode, brand: 'Our brand', package_size: '500 g', origin: 'manual', remember: true, base_revision: null },
  })

describe('private food recognition plus canonical stock (D1)', () => {
  let d1: SqliteD1
  const create = (input: ReturnType<typeof body>) => intakeD1Inventory(actor, input, crypto.randomUUID(), d1.db)
  const product = (familyId: string) =>
    d1.get<{ name: string; revision: number }>('SELECT name, revision FROM "FoodProduct" WHERE family_id = ? AND barcode = ?', familyId, barcode)

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: family, name: 'Food fixture', invite_code: 'fx-food', features: { inventory: true } },
      { id: other, name: 'Other fixture', invite_code: 'fx-food-other' },
    ])
    d1.insert('User', { id: user, family_id: family, role: 'parent', name: 'Fixture parent', email: 'fx-food@example.test' })
  })
  afterEach(() => d1.sql.close())

  it("stores private corrections and separate lots without sharing another household's identity", async () => {
    d1.insert('FoodProduct', { id: 'fx-food-other-product', family_id: other, barcode, name: 'Other household secret name' })
    const first = await create(body())
    expect(first.status).toBe(201)
    expect(product(family)).toEqual({ name: 'Our beans', revision: 0 })
    expect((await create(body())).status).toBe(201)
    expect(d1.count('InventoryItem', 'family_id = ? AND barcode = ?', family, barcode)).toBe(2)
    expect(product(other)!.name).toBe('Other household secret name')
    expect(d1.count('InventoryItem', 'family_id = ?', other)).toBe(0)
  })

  it('refuses stale changed corrections before creating stock and accepts an explicit refreshed revision', async () => {
    await create(body())
    const beforeCount = d1.count('InventoryItem', 'family_id = ?', family)
    const input = body()
    input.item.name = 'Changed family label'
    expect((await create(input)).body).toEqual({ error: { code: 'PRODUCT_CHANGED' } })
    expect(d1.count('InventoryItem', 'family_id = ?', family)).toBe(beforeCount)
    input.product!.base_revision = 0
    expect((await create(input)).status).toBe(201)
    expect(product(family)!.revision).toBe(1)
    const oldStock = d1.get<{ name: string; package_size: string; amount: number }>(
      'SELECT name, package_size, amount FROM "InventoryItem" WHERE family_id = ? ORDER BY created_at, rowid LIMIT 1', family)!
    expect(oldStock).toEqual({ name: 'Our beans', package_size: '500 g', amount: 2 })
  })
})
