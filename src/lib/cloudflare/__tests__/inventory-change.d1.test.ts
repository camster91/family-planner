// Atomic reviewed inventory changes on D1 (ported from the PostgreSQL
// inventory-change.integration.test.ts, retire-postgres step 3): the D1 twin
// `changeD1Inventory`. Each change, its history row and its completed receipt
// are one batch, so a failed batch leaves nothing; versions guard stale
// deductions, edits and removes; authority is rechecked against the User row.
//
// D1 differences (asserted as D1 behaviour): there is no separate
// confirmation step, so a completed receipt replays its stored body even after
// the item was later removed (Postgres answered CHANGE_ORIGINAL_REMOVED from
// confirmInventoryChange); a session whose role changed is stale (401)
// before it is a refused child (403); the receipt stores the underlying
// effect's response and every reply is compacted; a foreign ingredient link
// throws InventoryInputError (route: 400 INGREDIENT_UNAVAILABLE).
import crypto from 'node:crypto'
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { inventoryChangeInput, type InventoryChangeOperation } from '@/lib/inventory-change-contract'
import { InventoryInputError } from '@/lib/inventory'
import { changeD1Inventory } from '../inventory'

const familyId = 'fx-change-family', otherId = 'fx-change-other', userId = 'fx-change-parent'
const actor = { userId, familyId, role: 'parent', generation: 0 }

describe('atomic reviewed inventory changes (D1)', () => {
  let d1: SqliteD1
  let seq = 0
  const input = (operation: InventoryChangeOperation, extra: Record<string, unknown> = {}) =>
    inventoryChangeInput.parse({
      protocol: 'herewoven.inventory-change.v1',
      expected_user_id: userId,
      expected_family_id: familyId,
      issued_at: new Date().toISOString(),
      operation,
      ...extra,
    })
  const stock = (household = familyId) => {
    const id = `fx-change-item-${++seq}`
    const updated_at = new Date(Date.now() - 60_000)
    d1.insert('InventoryItem', { id, family_id: household, name: 'Fixture beans', amount: 2, unit: 'cans', location: 'pantry', added_by: household === familyId ? userId : null, updated_at })
    return { id, version: updated_at.toISOString() }
  }
  const version = (id: string) => new Date(d1.get<{ u: number }>('SELECT updated_at AS u FROM "InventoryItem" WHERE id = ?', id)!.u).toISOString()
  const item = (id: string) => d1.get<Record<string, unknown>>('SELECT * FROM "InventoryItem" WHERE id = ?', id)
  const execute = (body: ReturnType<typeof input>, key: string = crypto.randomUUID(), who = actor) => changeD1Inventory(who, body, key, d1.db)
  const failNext = (event: 'INSERT' | 'UPDATE' | 'DELETE', table: string) =>
    d1.sql.exec(`CREATE TRIGGER fail_commit BEFORE ${event} ON "${table}" BEGIN SELECT RAISE(ABORT, 'fixture commit failure'); END`)

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: familyId, name: 'Stock fixture', invite_code: 'fx-change', features: { inventory: true } },
      { id: otherId, name: 'Other fixture', invite_code: 'fx-change-other', features: { inventory: true } },
    ])
    d1.insert('User', { id: userId, family_id: familyId, name: 'Fixture parent', role: 'parent', email: 'fx-change@example.test' })
  })
  afterEach(() => d1.sql.close())

  it('converges duplicate recovery, keeps a compact receipt and refuses a new stale-version deduction', async () => {
    const stocked = stock()
    const body = input({ kind: 'consume', item_id: stocked.id, expected_version: stocked.version, amount: 0.5 })
    const key = crypto.randomUUID()
    const results = await Promise.all([execute(body, key), execute(body, key)])
    expect(results.map((result) => result.status)).toEqual([200, 200])
    expect(results[0].body).toEqual(results[1].body)
    expect(item(stocked.id)!.amount).toBe(1.5)
    expect(d1.count('InventoryAdjustment', 'item_id = ?', stocked.id)).toBe(1)
    expect((await execute(body)).body).toEqual({ error: { code: 'CHANGE_CONFLICT' } })
    expect(results[0].body).not.toHaveProperty('amount')
    // D1 stores the underlying consume response in the receipt and compacts on
    // every reply; the stored adjustment is the one the receipt names.
    const saved = d1.get<{ b: string }>('SELECT response_body AS b FROM "IdempotencyRecord" WHERE key = ?', key)!
    expect(JSON.parse(saved.b).adjustment.id).toBe((results[0].body as { adjustmentId: string }).adjustmentId)
    // D1: a completed receipt replays its stored body even after the item is gone.
    d1.run('DELETE FROM "InventoryItem" WHERE id = ?', stocked.id)
    const replay = await execute(body, key)
    expect(replay).toMatchObject({ status: 200, body: results[0].body, replayed: true })
    expect(item(stocked.id)).toBeUndefined()
  })

  it('rolls stock, history and receipt back together when the batch fails', async () => {
    const stocked = stock()
    failNext('INSERT', 'InventoryAdjustment')
    await expect(execute(input({ kind: 'discard', item_id: stocked.id, expected_version: stocked.version }))).rejects.toThrow('fixture commit failure')
    expect(item(stocked.id)!.status).toBe('active')
    expect(d1.count('InventoryAdjustment', 'item_id = ?', stocked.id)).toBe(0)
    expect(d1.count('IdempotencyRecord')).toBe(0)
  })

  it('restores one unchanged adjustment once and refuses Undo after a later item edit', async () => {
    const stocked = stock()
    const changed = await execute(input({ kind: 'consume', item_id: stocked.id, expected_version: stocked.version, amount: 0.5 }))
    const adjustmentId = (changed.body as { adjustmentId: string }).adjustmentId
    const undo = input({ kind: 'undo', adjustment_id: adjustmentId })
    const key = crypto.randomUUID()
    expect((await execute(undo, key)).status).toBe(200)
    expect((await execute(undo, key)).status).toBe(200)
    expect(item(stocked.id)!.amount).toBe(2)
    const later = await execute(input({ kind: 'discard', item_id: stocked.id, expected_version: version(stocked.id) }))
    d1.run('UPDATE "InventoryItem" SET name = ?, updated_at = ? WHERE id = ?', 'Later edit', Date.now() + 1000, stocked.id)
    expect((await execute(input({ kind: 'undo', adjustment_id: (later.body as { adjustmentId: string }).adjustmentId }))).body)
      .toEqual({ error: { code: 'CHANGE_CONFLICT' } })
  })

  it('refuses foreign targets, excessive amounts, revoked sessions, role changes and expired intent', async () => {
    const foreign = stock(otherId)
    const stocked = stock()
    expect((await execute(input({ kind: 'discard', item_id: foreign.id, expected_version: foreign.version }))).status).toBe(404)
    expect((await execute(input({ kind: 'consume', item_id: stocked.id, expected_version: stocked.version, amount: 3 }))).body)
      .toEqual({ error: { code: 'CHANGE_AMOUNT_INVALID' } })
    const body = input({ kind: 'discard', item_id: stocked.id, expected_version: stocked.version })
    expect((await execute(body, undefined, { ...actor, generation: 1 })).status).toBe(401)
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'child', userId)
    expect((await execute(body)).status).toBe(401)
    expect((await execute(body, undefined, { ...actor, role: 'child' })).status).toBe(403)
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'parent', userId)
    const expired = input(body.operation, { issued_at: new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString() })
    expect((await execute(expired)).body).toEqual({ error: { code: 'CHANGE_INTENT_EXPIRED' } })
    expect((await execute(input(body.operation, { expected_family_id: otherId }))).status).toBe(403)
    expect(item(stocked.id)!.status).toBe('active')
    expect(item(foreign.id)!.status).toBe('active')
    expect(d1.count('InventoryAdjustment')).toBe(0)
  })

  it('commits one reviewed edit and rejects stale overwrites without replaying cached fields', async () => {
    const stocked = stock()
    const body = input({
      kind: 'edit',
      item_id: stocked.id,
      expected_version: stocked.version,
      changes: { name: 'Reviewed beans', location: 'freezer', expires_on: '2027-05-20', date_kind: 'best_before' },
    })
    const key = crypto.randomUUID()
    const result = await execute(body, key)
    expect(result).toEqual({ status: 200, body: { itemId: stocked.id, kind: 'edit' }, replayed: false })
    expect((await execute(body, key)).body).toEqual(result.body)
    expect((await execute(body)).body).toEqual({ error: { code: 'CHANGE_CONFLICT' } })
    expect(item(stocked.id)).toMatchObject({ name: 'Reviewed beans', location: 'freezer', amount: 2, unit: 'cans' })
    d1.run('UPDATE "InventoryItem" SET name = ? WHERE id = ?', 'Later household edit', stocked.id)
    expect((await execute(body, key)).status).toBe(200)
    expect(item(stocked.id)!.name).toBe('Later household edit')
  })

  it('removes the item with its history and replays the exact removal receipt', async () => {
    const stocked = stock()
    await execute(input({ kind: 'consume', item_id: stocked.id, expected_version: stocked.version, amount: 0.5 }))
    const body = input({ kind: 'remove', item_id: stocked.id, expected_version: version(stocked.id) })
    const key = crypto.randomUUID()
    const result = await execute(body, key)
    expect(result).toEqual({ status: 200, body: { itemId: stocked.id, kind: 'remove' }, replayed: false })
    expect(item(stocked.id)).toBeUndefined()
    expect(d1.count('InventoryAdjustment', 'item_id = ?', stocked.id)).toBe(0)
    expect((await execute(body, key)).body).toEqual(result.body)
  })

  it.each([
    ['edit', 'UPDATE'],
    ['remove', 'DELETE'],
  ] as const)('rolls %s and its receipt back together on a failed commit', async (kind, event) => {
    const stocked = stock()
    const operation: InventoryChangeOperation = kind === 'edit'
      ? { kind, item_id: stocked.id, expected_version: stocked.version, changes: { name: 'Must roll back' } }
      : { kind, item_id: stocked.id, expected_version: stocked.version }
    failNext(event, 'InventoryItem')
    await expect(execute(input(operation))).rejects.toThrow('fixture commit failure')
    expect(item(stocked.id)!.name).toBe('Fixture beans')
    expect(d1.count('IdempotencyRecord')).toBe(0)
  })

  it('refuses stale remove and foreign ingredient links before changing any owned stock', async () => {
    const stocked = stock()
    d1.insert('Ingredient', { id: 'fx-change-foreign-ingredient', family_id: otherId, name: 'Foreign fixture ingredient' })
    // D1 throws InventoryInputError here; POST /api/inventory/change maps it to
    // 400 INGREDIENT_UNAVAILABLE (Postgres answered CHANGE_EDIT_INVALID).
    await expect(execute(input({ kind: 'edit', item_id: stocked.id, expected_version: stocked.version, changes: { ingredient_id: 'fx-change-foreign-ingredient' } })))
      .rejects.toThrow(InventoryInputError)
    expect(item(stocked.id)!.ingredient_id).toBeNull()
    const stale = input({ kind: 'remove', item_id: stocked.id, expected_version: stocked.version })
    d1.run('UPDATE "InventoryItem" SET unit = ?, updated_at = updated_at + 1 WHERE id = ?', 'packages', stocked.id)
    expect((await execute(stale)).body).toEqual({ error: { code: 'CHANGE_CONFLICT' } })
    expect(item(stocked.id)!.unit).toBe('packages')
  })
})
