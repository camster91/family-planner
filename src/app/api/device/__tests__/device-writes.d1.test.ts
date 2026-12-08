// Shared-tablet writes (#274) on D1 (ported from the PostgreSQL
// device-writes.integration.test.ts): the household-scoped item lookup, the
// idempotency receipt under a replay, the JSON audit metadata the tablet Undo
// reads back, the `Family.device_writes_enabled` column and two-household
// isolation. Real routes, real device session cookies, real D1 migrations.
//
// D1 commits the effect and its completed receipt in one batch, so the
// Postgres "row committed but receipt not completed" takeover state cannot
// arise; that case is replaced by "an abandoned in-flight receipt is taken
// over and writes exactly one row". The Postgres list-row lock race becomes a
// list deleted between the route's reads and its write batch.
import { json, routeRequest, setCloudflareTestEnv, useD1, params } from '@/__tests__/helpers/d1-harness'
import type { D1Store } from '@/lib/cloudflare/database'
import { prepareD1DeviceSession } from '@/lib/cloudflare/device-sessions'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { PATCH as tickItem } from '../lists/items/[id]/route'
import { POST as addItem } from '../lists/[id]/items/route'
import { POST as completeChore } from '../chores/[id]/complete/route'
import { POST as undoChore } from '../chores/[id]/uncomplete/route'

const FAM = 'dwd1-family'
const FAM2 = 'dwd1-family-2'
const PARENT = 'dwd1-parent'
const CHILD = 'dwd1-child'
const OTHER = 'dwd1-other'
const LIST = 'dwd1-list'
const LIST2 = 'dwd1-list-2'
const ITEM = 'dwd1-item'
const ITEM2 = 'dwd1-item-2'
const CHORE = 'dwd1-chore'
const CHORE2 = 'dwd1-chore-2'

describe('shared-tablet writes on D1', () => {
  const d1 = useD1()
  const priorShared = process.env.SHARED_DEVICE_ENABLED
  let access1 = ''
  let access2 = ''
  let seq = 0
  const key = () => `dwd1-key-${String(++seq).padStart(4, '0')}-abcdef`
  const request = (access: string, body: unknown, k: string | null = key(), method = 'POST') =>
    routeRequest('/api/device/test', { method, body, headers: { cookie: `fp_device=${access}`, ...(k ? { 'Idempotency-Key': k } : {}) } })

  beforeAll(() => { process.env.SHARED_DEVICE_ENABLED = 'true' })
  afterAll(() => {
    if (priorShared === undefined) delete process.env.SHARED_DEVICE_ENABLED
    else process.env.SHARED_DEVICE_ENABLED = priorShared
  })

  beforeEach(async () => {
    d1.seed.household({ id: FAM, device_writes_enabled: true, members: [{ id: PARENT, role: 'parent', name: 'Pat Parent' }, { id: CHILD, role: 'child', name: 'Casey Child' }] })
    d1.seed.household({ id: FAM2, device_writes_enabled: true, members: [{ id: OTHER, role: 'parent', name: 'Other Parent' }] })
    d1.insert('List', [
      { id: LIST, family_id: FAM, name: 'Groceries', type: 'grocery', created_by: PARENT },
      { id: LIST2, family_id: FAM2, name: 'Groceries', type: 'grocery', created_by: OTHER },
    ])
    d1.insert('ListItem', [
      { id: ITEM, list_id: LIST, content: 'Milk', added_by: PARENT },
      { id: ITEM2, list_id: LIST2, content: 'Other milk', added_by: OTHER },
    ])
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')
    d1.insert('Chore', [
      { id: CHORE, family_id: FAM, title: 'Feed the cat', assigned_to: CHILD, due_date: today, created_by: PARENT },
      { id: CHORE2, family_id: FAM2, title: 'Other chore', assigned_to: OTHER, due_date: today, created_by: OTHER },
    ])
    const now = new Date()
    for (const [fam, set] of [[FAM, (t: string) => (access1 = t)], [FAM2, (t: string) => (access2 = t)]] as const) {
      const id = `${fam}-tablet`
      d1.insert('HouseholdDevice', { id, family_id: fam, label: 'Kitchen', platform: 'web' })
      const session = prepareD1DeviceSession(d1.db, id, fam, now)
      await d1.db.batch(session.statements)
      set(session.tokens.accessToken)
    }
  })

  // Every table a device write can touch, for "nothing was written" checks.
  const writeState = () => ({
    items: d1.all('SELECT id, checked, checked_by FROM "ListItem" ORDER BY id'),
    chores: d1.all('SELECT id, status, completed_at FROM "Chore" ORDER BY id'),
    receipts: d1.count('IdempotencyRecord'),
    audits: d1.count('DeviceAuditEvent'),
    activity: d1.count('Activity'),
    lastSeen: d1.all('SELECT id, last_seen_at FROM "HouseholdDevice" ORDER BY id'),
  })
  const clearsDeviceCookies = (res: Response & { cookies?: { get(name: string): { value: string; maxAge?: number } | undefined } }) =>
    ['fp_device', 'fp_device_refresh'].every((name) => {
      const cookie = res.cookies?.get(name)
      return cookie !== undefined && cookie.value === '' && cookie.maxAge === 0
    })

  it('kill switch off: every write route is 404, expires the device cookies and writes nothing', async () => {
    const before = writeState()
    process.env.SHARED_DEVICE_ENABLED = 'false'
    try {
      for (const res of [
        await tickItem(request(access1, { checked: true, actingMemberId: CHILD }, key(), 'PATCH'), params({ id: ITEM })),
        await addItem(request(access1, { content: 'Eggs', actingMemberId: CHILD }), params({ id: LIST })),
        await completeChore(request(access1, { actingMemberId: CHILD }), params({ id: CHORE })),
        await undoChore(request(access1, { actingMemberId: CHILD }), params({ id: CHORE })),
      ]) {
        expect(res.status).toBe(404)
        expect(clearsDeviceCookies(res)).toBe(true)
      }
    } finally {
      process.env.SHARED_DEVICE_ENABLED = 'true'
    }
    expect(writeState()).toEqual(before)
  })

  it('a person session is not a device (401) even with the household opt-in on', async () => {
    const before = writeState()
    const res = await tickItem(
      routeRequest('/api/device/test', { as: PARENT, method: 'PATCH', body: { checked: true, actingMemberId: PARENT }, headers: { 'Idempotency-Key': key() } }),
      params({ id: ITEM }),
    )
    expect(res.status).toBe(401)
    expect(writeState()).toEqual(before)
  })

  it('the column defaults off and gates every write', async () => {
    d1.insert('Family', { id: 'dwd1-default', name: 'Default', invite_code: 'dwd1-default' })
    expect(d1.get('SELECT device_writes_enabled FROM "Family" WHERE id = ?', 'dwd1-default')).toEqual({ device_writes_enabled: 0 })

    d1.run('UPDATE "Family" SET device_writes_enabled = 0 WHERE id = ?', FAM)
    const res = await tickItem(request(access1, { checked: true, actingMemberId: CHILD }, key(), 'PATCH'), params({ id: ITEM }))
    expect(res.status).toBe(403)
    expect(d1.get('SELECT checked FROM "ListItem" WHERE id = ?', ITEM)).toEqual({ checked: 0 })
  })

  it('ticks once per key, attributed to the member, isolated by household, audited with JSON metadata', async () => {
    const k = key()
    const first = await tickItem(request(access1, { checked: true, actingMemberId: CHILD }, k, 'PATCH'), params({ id: ITEM }))
    expect(first.status).toBe(200)
    const again = await tickItem(request(access1, { checked: true, actingMemberId: CHILD }, k, 'PATCH'), params({ id: ITEM }))
    expect(again.headers.get('Idempotency-Replayed')).toBe('true')
    expect(d1.get('SELECT checked, checked_by FROM "ListItem" WHERE id = ?', ITEM)).toEqual({ checked: 1, checked_by: CHILD })
    const events = d1.all<{ actor_user_id: string; metadata: string }>('SELECT actor_user_id, metadata FROM "DeviceAuditEvent" WHERE family_id = ? AND type = ?', FAM, 'device.member_action')
    expect(events).toHaveLength(1)
    expect(events[0].actor_user_id).toBe(CHILD)
    expect(JSON.parse(events[0].metadata)).toMatchObject({ action: 'list_item_check', targetId: ITEM })

    const foreign = await tickItem(request(access1, { checked: true, actingMemberId: CHILD }, key(), 'PATCH'), params({ id: ITEM2 }))
    expect(foreign.status).toBe(404)
    const foreignMember = await tickItem(request(access1, { checked: true, actingMemberId: OTHER }, key(), 'PATCH'), params({ id: ITEM }))
    expect(foreignMember.status).toBe(400)
    expect(d1.get('SELECT checked FROM "ListItem" WHERE id = ?', ITEM2)).toEqual({ checked: 0 })
  })

  it('quick add writes one row to the household list only', async () => {
    const k = key()
    const res = await addItem(request(access1, { content: 'Eggs', actingMemberId: CHILD }, k), params({ id: LIST }))
    expect(res.status).toBe(201)
    await addItem(request(access1, { content: 'Eggs', actingMemberId: CHILD }, k), params({ id: LIST }))
    expect(d1.count('ListItem', 'list_id = ? AND content = ? AND added_by = ?', LIST, 'Eggs', CHILD)).toBe(1)
    const foreign = await addItem(request(access2, { content: 'Eggs', actingMemberId: OTHER }), params({ id: LIST }))
    expect(foreign.status).toBe(404)
  })

  it('quick add replays its exact response and takes over an abandoned receipt once', async () => {
    const k = key()
    const first = await addItem(request(access1, { content: 'Butter', actingMemberId: CHILD }, k), params({ id: LIST }))
    expect(first.status).toBe(201)
    const firstBody = (await json(first)).body
    const retry = await addItem(request(access1, { content: 'Butter', actingMemberId: CHILD }, k), params({ id: LIST }))
    expect(retry.status).toBe(201)
    expect((await json(retry)).body).toEqual(firstBody)
    expect(d1.count('ListItem', 'list_id = ? AND content = ?', LIST, 'Butter')).toBe(1)

    // An in-flight receipt for the same request: fresh, it is in progress and
    // writes nothing; left behind by a dead request (older than the lock
    // timeout), it is taken over and the effect runs exactly once.
    const receipt = d1.get<{ scope: string; action: string; request_hash: string }>('SELECT scope, action, request_hash FROM "IdempotencyRecord" WHERE key = ?', k)!
    const pending = (id: string, k2: string, createdAt: Date) => d1.insert('IdempotencyRecord', {
      id, scope: receipt.scope, key: k2, family_id: FAM, user_id: null, action: receipt.action,
      request_hash: receipt.request_hash, created_at: createdAt, expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    })
    const fresh = key()
    pending('dwd1-fresh', fresh, new Date())
    const inProgress = await addItem(request(access1, { content: 'Butter', actingMemberId: CHILD }, fresh), params({ id: LIST }))
    expect(inProgress.status).toBe(409)
    expect(d1.count('ListItem', 'list_id = ? AND content = ?', LIST, 'Butter')).toBe(1)

    const abandoned = key()
    pending('dwd1-abandoned', abandoned, new Date(Date.now() - 60_000))
    const takeovers = await Promise.all([1, 2].map(() => addItem(request(access1, { content: 'Butter', actingMemberId: CHILD }, abandoned), params({ id: LIST }))))
    expect(takeovers.some((r) => r.status === 201)).toBe(true)
    expect(d1.count('ListItem', 'list_id = ? AND content = ?', LIST, 'Butter')).toBe(2)
    expect(d1.get<{ response_status: number }>('SELECT response_status FROM "IdempotencyRecord" WHERE key = ?', abandoned)!.response_status).toBe(201)
  })

  it('quick add to a list deleted before its write batch returns 404, not a foreign-key 500', async () => {
    // Delete the list after the route's reads, just before its write batch.
    const base = d1.db
    let deleted = false
    const racePrepare = (prepare: D1Store['prepare']) => (sql: string) => {
      if (!deleted && /INSERT INTO "ListItem"/.test(sql)) {
        deleted = true
        d1.run('DELETE FROM "List" WHERE id = ?', LIST)
      }
      return prepare(sql)
    }
    const racing = new Proxy(base, {
      get(target, property, receiver) {
        if (property === 'prepare') return racePrepare(target.prepare.bind(target))
        if (property === 'withSession') {
          return (...args: Parameters<D1Store['withSession']>) => {
            const session = target.withSession(...args)
            return { ...session, prepare: racePrepare(session.prepare.bind(session)), batch: session.batch.bind(session) }
          }
        }
        return Reflect.get(target, property, receiver)
      },
    })
    setCloudflareTestEnv({ DB: racing })
    const res = await addItem(request(access1, { content: 'Deleted while adding', actingMemberId: CHILD }), params({ id: LIST }))
    expect(deleted).toBe(true)
    expect(res.status).toBe(404)
    expect(d1.count('ListItem', 'list_id = ?', LIST)).toBe(0)
  })

  it('completes a chore due today and the same tablet can undo it; the other household cannot touch it', async () => {
    const foreign = await completeChore(request(access2, { actingMemberId: OTHER }), params({ id: CHORE }))
    expect(foreign.status).toBe(404)

    const res = await completeChore(request(access1, { actingMemberId: CHILD }), params({ id: CHORE }))
    expect(res.status).toBe(200)
    expect(d1.get('SELECT status FROM "Chore" WHERE id = ?', CHORE)).toEqual({ status: 'completed' })
    expect(d1.count('Activity', 'family_id = ? AND user_id = ? AND type = ?', FAM, CHILD, 'chore_completed')).toBe(1)

    const otherUndo = await undoChore(request(access2, { actingMemberId: OTHER }), params({ id: CHORE }))
    expect(otherUndo.status).toBe(404)
    const back = await undoChore(request(access1, { actingMemberId: CHILD }), params({ id: CHORE }))
    expect(back.status).toBe(200)
    expect(d1.get('SELECT status FROM "Chore" WHERE id = ?', CHORE)).toEqual({ status: 'pending' })
  })
})
