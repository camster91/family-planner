// Reviewed canonical inventory replacement restocking on D1 (ported from the
// PostgreSQL inventory-restock.integration.test.ts, retire-postgres step 3):
// the D1 twins in inventory-recovery.ts. Different keys converge on one open
// replacement (the insert is guarded by NOT EXISTS plus changes()=1 in one
// batch), similar items need explicit review, foreign and missing sources
// answer alike, stale/expired/foreign intents are refused, and Undo is owned,
// windowed and keeps ticked rows.
import crypto from 'node:crypto'
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { restockInput, restockReceipt } from '@/lib/inventory-restock-contract'
import {
  confirmD1InventoryRestock,
  persistD1InventoryRestock,
  reviewD1InventoryRestock,
  undoD1InventoryRestock,
} from '../inventory-recovery'

const familyId = 'fx-restock-family', otherId = 'fx-restock-other', userId = 'fx-restock-parent'
const listId = 'fx-restock-list'
const actor = { userId, familyId, role: 'parent', generation: 0 }

describe('reviewed canonical inventory replacement restocking (D1)', () => {
  let d1: SqliteD1
  let seq = 0
  const stock = (family_id = familyId) => {
    const id = `fx-restock-item-${++seq}`
    const updated_at = new Date(Date.now() - 60_000)
    d1.insert('InventoryItem', { id, family_id, name: 'Fixture beans', amount: 0, unit: 'cans', location: 'pantry', status: 'consumed', added_by: family_id === familyId ? userId : null, updated_at })
    return { id, updated_at }
  }
  const input = (item: { id: string; updated_at: Date }, extra = {}) =>
    restockInput.parse({
      protocol: 'herewoven.inventory-restock.v1',
      expected_user_id: userId,
      expected_family_id: familyId,
      issued_at: new Date().toISOString(),
      item_id: item.id,
      expected_version: item.updated_at.toISOString(),
      list_id: listId,
      content: 'Fixture replacement beans',
      amount: 3,
      unit: 'cans',
      allow_similar: false,
      ...extra,
    })
  const persist = (body: ReturnType<typeof input>, key: string = crypto.randomUUID()) => persistD1InventoryRestock(actor, body, key, d1.db)

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: familyId, name: 'Restock fixture', invite_code: 'fx-restock', features: { inventory: true, lists: true } },
      { id: otherId, name: 'Other fixture', invite_code: 'fx-restock-other', features: { inventory: true, lists: true } },
    ])
    d1.insert('User', { id: userId, family_id: familyId, role: 'parent', name: 'Fixture parent', email: 'fx-restock@example.test' })
    d1.insert('List', { id: listId, family_id: familyId, name: 'Fixture groceries', type: 'grocery', created_by: userId })
  })
  afterEach(() => d1.sql.close())

  it('converges different keys on one open replacement and retains original purchase quantity/provenance', async () => {
    const item = stock(), body = input(item)
    const results = await Promise.all([persist(body), persist(body)])
    expect(results.map((r) => r.status)).toEqual([201, 201])
    const parsed = results.map((result) => restockReceipt.parse(result.body))
    expect(parsed.filter((row) => row.created)).toHaveLength(1)
    expect(parsed[0].itemId).toBe(parsed[1].itemId)
    const row = d1.get<Record<string, unknown>>('SELECT * FROM "ListItem" WHERE id = ?', parsed[0].itemId)!
    expect(row).toMatchObject({ amount: 3, unit: 'cans', source: 'manual', source_key: `inventory:${item.id}` })
    expect(d1.get<{ amount: number }>('SELECT amount FROM "InventoryItem" WHERE id = ?', item.id)!.amount).toBe(0)
    const created = results[parsed.findIndex((p) => p.created)]
    expect(await confirmD1InventoryRestock(actor, created, body, d1.db)).toMatchObject({ status: 201 })
    d1.run('DELETE FROM "ListItem" WHERE id = ?', row.id)
    expect(await confirmD1InventoryRestock(actor, created, body, d1.db)).toMatchObject({
      status: 409,
      body: { error: { code: 'RESTOCK_ORIGINAL_REMOVED' } },
    })
  })

  it('requires explicit similar-item review and leaves foreign/missing sources indistinguishable', async () => {
    const item = stock(), body = input(item)
    d1.insert('ListItem', { id: 'fx-restock-dup', list_id: listId, content: body.content, added_by: userId })
    const review = await reviewD1InventoryRestock(actor, { itemId: item.id, listId, content: body.content }, d1.db)
    expect(review).toMatchObject({ status: 200, body: { similar: expect.arrayContaining([expect.objectContaining({ id: 'fx-restock-dup' })]) } })
    expect(await persist(body)).toMatchObject({ status: 409, body: { error: { code: 'RESTOCK_DUPLICATE_REVIEW_REQUIRED' } } })
    expect(await persist({ ...body, allow_similar: true })).toMatchObject({ status: 201 })
    const foreign = stock(otherId)
    expect(await reviewD1InventoryRestock(actor, { itemId: foreign.id }, d1.db))
      .toEqual(await reviewD1InventoryRestock(actor, { itemId: 'missing-fixture' }, d1.db))
  })

  it('checks source version, original context and intent age before creating a replacement', async () => {
    const item = stock()
    const body = input(item, { expected_version: new Date(0).toISOString() })
    expect(await persist(body)).toMatchObject({ status: 409, body: { error: { code: 'RESTOCK_SOURCE_CHANGED' } } })
    const old = input(item, { issued_at: new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString() })
    expect(await persist(old)).toMatchObject({ status: 409, body: { error: { code: 'RESTOCK_INTENT_EXPIRED' } } })
    expect(await persist({ ...input(item), expected_family_id: otherId })).toMatchObject({ status: 403 })
    expect(d1.count('ListItem', 'list_id = ?', listId)).toBe(0)
    expect(d1.count('IdempotencyRecord')).toBe(0)
  })

  it('uses owned ten-minute Undo while preserving checked rows and denying a later child role', async () => {
    const item = stock(), body = input(item, { allow_similar: true })
    const proof = restockReceipt.parse((await persist(body)).body)
    d1.run('UPDATE "ListItem" SET checked = 1 WHERE id = ?', proof.itemId)
    expect(await undoD1InventoryRestock(actor, proof.requestId, d1.db)).toMatchObject({ status: 200, body: { removedCount: 0, keptCheckedCount: 1 } })
    d1.run('UPDATE "ListItem" SET checked = 0 WHERE id = ?', proof.itemId)
    expect(await undoD1InventoryRestock(actor, proof.requestId, d1.db)).toMatchObject({ status: 200, body: { removedCount: 1 } })
    expect(await undoD1InventoryRestock(actor, proof.requestId, d1.db)).toMatchObject({ status: 200, body: { removedCount: 0 } })
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'child', userId)
    // D1 sessions carry the role: the old parent session is stale (401); a
    // current child session is refused (403).
    expect(await reviewD1InventoryRestock(actor, { itemId: item.id }, d1.db)).toMatchObject({ status: 401 })
    expect(await reviewD1InventoryRestock({ ...actor, role: 'child' }, { itemId: item.id }, d1.db)).toMatchObject({ status: 403 })
  })

  it('refuses undo past the window and by another member', async () => {
    const item = stock(), body = input(item, { allow_similar: true })
    const proof = restockReceipt.parse((await persist(body)).body)
    d1.insert('User', { id: 'fx-restock-teen', family_id: familyId, role: 'teen', name: 'Teen', email: 'fx-restock-teen@example.test' })
    expect(await undoD1InventoryRestock({ ...actor, userId: 'fx-restock-teen', role: 'teen' }, proof.requestId, d1.db))
      .toMatchObject({ status: 403, body: { error: { code: 'UNDO_NOT_ALLOWED' } } })
    expect(await undoD1InventoryRestock(actor, proof.requestId, d1.db, new Date(Date.now() + 11 * 60_000)))
      .toMatchObject({ status: 409, body: { error: { code: 'UNDO_WINDOW_EXPIRED' } } })
    expect(d1.count('ListItem', 'id = ?', proof.itemId)).toBe(1)
  })
})
