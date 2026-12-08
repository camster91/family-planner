// Canonical reviewed stock intake on D1 (ported from the PostgreSQL
// inventory-intake.integration.test.ts, retire-postgres step 3). The D1 twin
// `intakeD1Inventory` commits the item and its completed receipt in one
// guarded batch, so: concurrent same-key saves converge on one item, a
// deleted item is never recreated by replay, a failed batch leaves neither
// stock nor receipt, and stale authority is refused before any write.
import crypto from 'node:crypto'
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { inventoryIntakeInput } from '@/lib/inventory-intake-contract'
import { intakeD1Inventory } from '../inventory'

const familyId = 'fx-intake-family'
const otherFamily = 'fx-intake-other'
const userId = 'fx-intake-parent'
const actor = { userId, familyId, role: 'parent', generation: 0 }

const input = (change: Record<string, unknown> = {}) =>
  inventoryIntakeInput.parse({
    protocol: 'herewoven.inventory-intake.v1',
    expected_user_id: userId,
    expected_family_id: familyId,
    issued_at: new Date().toISOString(),
    item: { name: 'Fixture beans', amount: 2, unit: 'cans', location: 'pantry', expires_on: '2027-10-19', date_kind: 'best_before' },
    ...change,
  })

describe('canonical reviewed stock intake (D1)', () => {
  let d1: SqliteD1
  const save = (body = input(), key: string = crypto.randomUUID(), who = actor) => intakeD1Inventory(who, body, key, d1.db)
  const items = () => d1.count('InventoryItem', 'family_id = ?', familyId)
  const receipts = () => d1.count('IdempotencyRecord', 'family_id = ?', familyId)

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: familyId, name: 'Intake fixture', invite_code: 'fx-intake', features: { inventory: true } },
      { id: otherFamily, name: 'Other fixture', invite_code: 'fx-intake-other', features: { inventory: true } },
    ])
    d1.insert('User', { id: userId, family_id: familyId, name: 'Fixture parent', role: 'parent', email: 'fx-intake@example.test' })
  })
  afterEach(() => d1.sql.close())

  it('converges concurrent saves of one key to one canonical item and never recreates a deleted item', async () => {
    const body = input()
    const key = crypto.randomUUID()
    const results = await Promise.all([save(body, key), save(body, key)])
    expect(results.map((result) => result.status)).toEqual([201, 201])
    expect(results[0].body).toEqual(results[1].body)
    const itemId = (results[0].body as { itemId: string }).itemId
    expect(items()).toBe(1)
    expect(JSON.parse(d1.get<{ b: string }>('SELECT response_body AS b FROM "IdempotencyRecord" WHERE key = ?', key)!.b)).toEqual({ itemId })

    d1.run('DELETE FROM "InventoryItem" WHERE id = ?', itemId)
    const replay = await save(body, key)
    expect(replay.body).toEqual({ error: { code: 'INTAKE_ITEM_REMOVED' } })
    expect(items()).toBe(0)
  })

  it('rolls stock and receipt back together when the batch fails', async () => {
    d1.sql.exec(`CREATE TRIGGER fail_intake BEFORE INSERT ON "InventoryItem" BEGIN SELECT RAISE(ABORT, 'Fixture commit failure'); END`)
    await expect(save()).rejects.toThrow('Fixture commit failure')
    expect(items()).toBe(0)
    expect(receipts()).toBe(0)
  })

  it('refuses actor/family/role/session/expired intent before creating stock', async () => {
    expect((await save(input(), undefined, { ...actor, generation: 1 })).status).toBe(401)
    for (const change of [
      { expected_family_id: otherFamily },
      { expected_user_id: 'foreign_user' },
      { issued_at: new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString() },
    ]) {
      const result = await save(input(change))
      expect(result.status).toBeGreaterThanOrEqual(400)
    }
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'child', userId)
    expect((await save(input(), undefined, { ...actor, role: 'child' })).status).toBe(403)
    expect(items()).toBe(0)
    expect(receipts()).toBe(0)
  })
})
