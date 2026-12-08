// D1 receipt semantics for keyed person effects (ported from the PostgreSQL
// src/lib/__tests__/idempotency.integration.test.ts). On D1 the receipt and the
// effect commit in one native batch guarded by read witnesses, so concurrent
// duplicates with one key apply the effect exactly once and the losers replay
// the stored response after their stale batch is refused.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { hashIdempotentRequest } from '@/lib/idempotency-hash'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { D1PersonReceiptError, executeD1PersonEffect } from '../person-effect'

const FAM = 'idemint-family'
const FAM2 = 'idemint-family-2'
const USER = 'idemint-user'
const USER2 = 'idemint-user-2'
const LIST = 'idemint-list'
const ITEM = 'idemint-item'
const ACTION = 'list-item.update'

jest.setTimeout(30_000)

describe('executeD1PersonEffect receipts on D1', () => {
  let d1: SqliteD1

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: FAM, name: 'Idem Int', invite_code: 'idemint-invite' },
      { id: FAM2, name: 'Idem Int 2', invite_code: 'idemint-invite-2' },
    ])
    d1.insert('User', [
      { id: USER, email: 'u@idemint.test', name: 'U', role: 'parent', family_id: FAM },
      { id: USER2, email: 'u2@idemint.test', name: 'U2', role: 'parent', family_id: FAM2 },
    ])
    d1.insert('List', { id: LIST, family_id: FAM, name: 'Groceries', type: 'grocery', created_by: USER })
    d1.insert('ListItem', { id: ITEM, list_id: LIST, content: 'Milk', added_by: USER, quantity: 1 })
  })
  afterEach(() => d1.sql.close())

  const actor = (userId = USER, familyId = FAM) => ({ userId, familyId, role: 'parent', generation: 0 })
  const quantity = () => d1.get<{ quantity: number }>('SELECT quantity FROM "ListItem" WHERE id = ?', ITEM)!.quantity

  /** A keyed increment whose plan reads the item, so the read is witnessed. */
  const increment = (key: string | null, input: unknown = { itemId: ITEM, checked: true }, onPlan?: () => void) =>
    executeD1PersonEffect({
      actor: actor(),
      action: ACTION,
      input,
      key,
      database: d1.db,
      authorize: async () => null,
      plan: async (db) => {
        onPlan?.()
        const item = await db.listItem.findUnique({ where: { id: ITEM } })
        return {
          status: 200,
          body: { success: true, quantity: (item?.quantity ?? 0) + 1 },
          effects: (session) => [session.prepare('UPDATE "ListItem" SET quantity = quantity + 1 WHERE id = ?1').bind(ITEM)],
        }
      },
    })

  it('concurrent duplicates with one key apply the effect exactly once', async () => {
    const key = '9c1f4e0a-7a3b-4c52-9d0e-5b6a7c8d9e0f'
    const settled = await Promise.allSettled(Array.from({ length: 8 }, () => increment(key)))
    const results = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    // A duplicate either replays the stored receipt or, if it exhausted its
    // retries, reports IN_PROGRESS; it never applies the effect a second time.
    for (const r of settled) {
      if (r.status === 'rejected') expect((r.reason as D1PersonReceiptError).code).toBe('IDEMPOTENCY_IN_PROGRESS')
    }
    expect(results.filter((r) => !r.replayed)).toHaveLength(1)
    for (const r of results) expect(r).toMatchObject({ status: 200, body: { success: true, quantity: 2 } })
    expect(quantity()).toBe(2)

    const replay = await increment(key)
    expect(replay).toMatchObject({ status: 200, replayed: true, body: { quantity: 2 } })
    expect(quantity()).toBe(2)
    const rows = d1.all<Record<string, unknown>>('SELECT * FROM "IdempotencyRecord" WHERE key = ?', key)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ response_status: 200, family_id: FAM, user_id: USER, scope: `user:${USER}`, action: ACTION })
  })

  it('sequential retries after the first finished are all replays', async () => {
    const key = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
    let plans = 0
    for (let i = 0; i < 5; i++) {
      const res = await increment(key, { a: 1 }, () => (plans += 1))
      expect(res.body).toEqual({ success: true, quantity: 2 })
      expect(res.replayed).toBe(i > 0)
    }
    expect(plans).toBe(1)
    expect(quantity()).toBe(2)
  })

  it('rejects a reused key with a different request and writes nothing', async () => {
    const key = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e'
    await increment(key, { checked: true })
    await expect(increment(key, { checked: false })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' })
    expect(quantity()).toBe(2)
  })

  it('reports an unexpired unfinished receipt as in progress without applying the effect', async () => {
    const key = '3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f'
    const input = { itemId: ITEM }
    d1.insert('IdempotencyRecord', {
      id: 'receipt-in-progress',
      scope: `user:${USER}`,
      key,
      family_id: FAM,
      user_id: USER,
      action: ACTION,
      request_hash: hashIdempotentRequest(ACTION, input),
      created_at: new Date(),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    })
    await expect(increment(key, input)).rejects.toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS' })
    expect(quantity()).toBe(1)
  })

  it('replaces an expired receipt and runs the effect again', async () => {
    const key = '4d5e6f7a-8b9c-4d0e-8f1a-3b4c5d6e7f8a'
    const input = { itemId: ITEM }
    d1.insert('IdempotencyRecord', {
      id: 'receipt-expired',
      scope: `user:${USER}`,
      key,
      family_id: FAM,
      user_id: USER,
      action: ACTION,
      request_hash: hashIdempotentRequest(ACTION, { other: true }),
      response_status: 200,
      response_body: { stale: true },
      created_at: new Date(Date.now() - 2 * IDEMPOTENCY_TTL_MS),
      expires_at: new Date(Date.now() - IDEMPOTENCY_TTL_MS),
    })
    const res = await increment(key, input)
    expect(res).toMatchObject({ replayed: false, body: { quantity: 2 } })
    expect(d1.count('IdempotencyRecord', 'key = ?', key)).toBe(1)
    expect(d1.count('IdempotencyRecord', 'id = ?', 'receipt-expired')).toBe(0)
  })

  it('stores no receipt for a refused plan, so a retry runs again', async () => {
    const key = '5e6f7a8b-9c0d-4e1f-8a2b-4c5d6e7f8a9b'
    let status = 409
    const run = () =>
      executeD1PersonEffect({
        actor: actor(),
        action: ACTION,
        input: {},
        key,
        database: d1.db,
        authorize: async () => null,
        plan: async () => ({ status, body: { status } }),
      })
    expect(await run()).toMatchObject({ status: 409, replayed: false })
    expect(d1.count('IdempotencyRecord', 'key = ?', key)).toBe(0)
    status = 200
    expect(await run()).toMatchObject({ status: 200, replayed: false })
    expect(d1.count('IdempotencyRecord', 'key = ?', key)).toBe(1)
  })

  it('the same key in another user scope is independent', async () => {
    const key = 'abcdefab-cdef-4abc-8def-abcdefabcdef'
    const run = (userId: string, familyId: string) =>
      executeD1PersonEffect({
        actor: actor(userId, familyId),
        action: 'x',
        input: {},
        key,
        database: d1.db,
        authorize: async () => null,
        plan: async () => ({ status: 200, body: { userId } }),
      })
    await run(USER, FAM)
    const other = await run(USER2, FAM2)
    expect(other).toMatchObject({ replayed: false, body: { userId: USER2 } })
    expect(d1.count('IdempotencyRecord', 'key = ?', key)).toBe(2)
  })

  it('records cascade away with their user', async () => {
    const tmpUser = 'idemint-tmp'
    d1.insert('User', { id: tmpUser, email: 'tmp@idemint.test', name: 'T', role: 'teen', family_id: FAM })
    await executeD1PersonEffect({
      actor: { userId: tmpUser, familyId: FAM, role: 'teen', generation: 0 },
      action: 'x',
      input: {},
      key: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      database: d1.db,
      authorize: async () => null,
      plan: async () => ({ status: 200, body: {} }),
    })
    expect(d1.count('IdempotencyRecord', 'user_id = ?', tmpUser)).toBe(1)
    d1.run('DELETE FROM "User" WHERE id = ?', tmpUser)
    expect(d1.count('IdempotencyRecord', 'user_id = ?', tmpUser)).toBe(0)
  })
})
