// Household audit history (#285) on D1 (ported from
// household-audit.integration.test.ts) through the real routes: the audit row
// commits in the same native batch as the change it records (a failing audit
// insert rolls the change back), the read route pages newest first for parents
// only and prunes expired rows, concurrent writers each keep their change and
// their own audit row, a deleted member's rows lose their actor, and deleting
// the household deletes its history.
//
// The Postgres cases that held a row lock (`FOR UPDATE`) to force overlap are
// asserted here as plain concurrent requests: D1 has no row locks; its
// guarantee is that each batch re-checks what it read, so the outcome must be
// the same.
import { json, params, routeRequest, sessionToken, useD1 } from '@/__tests__/helpers/d1-harness'
import { AUDIT_RETENTION_MS } from '@/lib/household-audit'

// The features route reads the session through next/headers (getServerActor);
// each concurrent request runs in its own async context with its own user.
jest.mock('next/headers', () => {
  const { AsyncLocalStorage } = require('async_hooks')
  const als = new AsyncLocalStorage()
  return {
    __als: als,
    cookies: async () => ({
      get: (name: string) => (name === 'session_token' && als.getStore() ? { value: als.getStore() } : undefined),
    }),
    headers: async () => new Headers(),
  }
})

import { PATCH as PATCH_BOARD } from '@/app/api/family/board-settings/route'
import { DELETE as DELETE_INVITE } from '@/app/api/family/invites/[id]/route'
import { GET as GET_AUDIT } from '@/app/api/audit/route'
import { PATCH as PATCH_FEATURES } from '@/app/api/family/features/route'
import { PATCH as PATCH_DEVICE } from '@/app/api/family/devices/[id]/route'
import { POST as REVOKE_DEVICE } from '@/app/api/family/devices/[id]/revoke/route'

const FAM = 'auditint-family'
const FAM2 = 'auditint-family-2'
const PARENT = 'auditint-parent'
const PARENT2 = 'auditint-parent-2'
const TEEN = 'auditint-teen'
const OTHER = 'auditint-other'

const asUser = <T,>(userId: string, fn: () => Promise<T>): Promise<T> =>
  (require('next/headers').__als as import('async_hooks').AsyncLocalStorage<string>).run(sessionToken(userId), fn)

describe('household audit history on D1', () => {
  const d1 = useD1()
  const prevShared = process.env.SHARED_DEVICE_ENABLED

  beforeAll(() => {
    process.env.SHARED_DEVICE_ENABLED = 'true'
  })
  afterAll(() => {
    if (prevShared === undefined) delete process.env.SHARED_DEVICE_ENABLED
    else process.env.SHARED_DEVICE_ENABLED = prevShared
  })

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    d1.seed.household({
      id: FAM,
      name: 'Audit home',
      members: [
        { id: PARENT, role: 'parent', name: 'Robin' },
        { id: PARENT2, role: 'parent', name: 'Sam' },
        { id: TEEN, role: 'teen', name: 'Kit' },
      ],
    })
    d1.seed.household({ id: FAM2, name: 'Audit other', members: [{ id: OTHER, role: 'parent', name: 'Other' }] })
  })
  afterEach(() => jest.restoreAllMocks())

  const patchBoard = (as: string, body: unknown) => PATCH_BOARD(routeRequest('/api/family/board-settings', { as, method: 'PATCH', body }))
  const idle = () => d1.get<{ m: number }>('SELECT ambient_idle_minutes AS m FROM "Family" WHERE id = ?', FAM)!.m
  const audits = (where = '1=1', ...p: unknown[]) => d1.count('AuditLog', `family_id = ? AND ${where}`, FAM, ...p)
  const addDevice = (id: string) => d1.insert('HouseholdDevice', { id, family_id: FAM, label: 'Kitchen', platform: 'web', created_by: PARENT })

  it('commits the change and its audit row together', async () => {
    const res = await patchBoard(PARENT, { display: { idleMinutes: 0 } })
    expect(res.status).toBe(200)
    expect(idle()).toBe(0)
    const rows = d1.all('SELECT actor_user_id, actor_kind, action, target_type, target_id, summary FROM "AuditLog" WHERE family_id = ?', FAM)
    expect(rows).toEqual([
      {
        actor_user_id: PARENT,
        actor_kind: 'person',
        action: 'board_settings.changed',
        target_type: 'family',
        target_id: FAM,
        summary: 'Changed the Today board settings: calm display',
      },
    ])
  })

  it('rolls back the change when its audit row cannot be written', async () => {
    const before = idle()
    d1.sql.exec(`CREATE TRIGGER auditint_fail BEFORE INSERT ON "AuditLog" BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END`)
    const res = await patchBoard(PARENT, { display: { idleMinutes: before === 30 ? 15 : 30 } })
    expect(res.status).toBeGreaterThanOrEqual(500)
    expect(idle()).toBe(before)
    expect(audits()).toBe(0)
  })

  it('revoking an invite writes its row; the read route pages newest first, parents only', async () => {
    d1.insert('FamilyInvite', {
      id: 'auditint-invite-row',
      family_id: FAM,
      email: 'kid@auditint.test',
      role: 'child',
      token_hash: 'auditint-hash',
      expires_at: new Date(Date.now() + 86_400_000),
      created_by: PARENT,
    })
    const del = await DELETE_INVITE(routeRequest('/api/family/invites/auditint-invite-row', { as: PARENT, method: 'DELETE' }), params({ id: 'auditint-invite-row' }))
    expect(del.status).toBe(200)
    expect(d1.count('FamilyInvite', 'id = ?', 'auditint-invite-row')).toBe(0)

    // 25 more rows sharing a few timestamps, plus one in the other household.
    const base = Date.now() - 60_000
    d1.insert(
      'AuditLog',
      Array.from({ length: 25 }, (_, i) => ({
        id: `auditint-row-${i}`,
        family_id: FAM,
        actor_user_id: PARENT2,
        actor_kind: 'person',
        action: 'feature.turned_on',
        target_type: 'feature',
        target_id: 'wishlist',
        summary: 'Turned on Wishlist',
        created_at: new Date(base - Math.floor(i / 5) * 1000),
      })),
    )
    d1.insert('AuditLog', {
      id: 'auditint-foreign',
      family_id: FAM2,
      actor_user_id: OTHER,
      actor_kind: 'person',
      action: 'feature.turned_on',
      target_type: 'feature',
      target_id: 'wishlist',
      summary: 'Other household row',
    })

    expect((await GET_AUDIT(routeRequest('/api/audit', { as: TEEN }))).status).toBe(403)

    const seen: string[] = []
    let cursor: string | null = null
    let first: any = null
    do {
      const res = await GET_AUDIT(routeRequest('/api/audit', { as: PARENT, query: cursor ? { limit: '10', cursor } : { limit: '10' } }))
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
      const { body } = await json(res)
      first = first ?? body
      seen.push(...body.entries.map((e: { id: string }) => e.id))
      cursor = body.nextCursor
    } while (cursor)
    expect(seen).toHaveLength(26)
    expect(new Set(seen).size).toBe(26)
    expect(first.entries[0]).toMatchObject({ action: 'invite.revoked', summary: 'Cancelled an invite to join as a child', actor: { id: PARENT, name: 'Robin' } })
    expect(JSON.stringify(first)).not.toContain('Other household row')
    expect(JSON.stringify(first)).not.toContain('kid@auditint.test')
  })

  it('prunes rows past 12 months when a parent reads', async () => {
    d1.insert('AuditLog', {
      id: 'auditint-old',
      family_id: FAM,
      actor_kind: 'person',
      action: 'feature.turned_off',
      target_type: 'feature',
      target_id: 'wishlist',
      summary: 'Turned off Wishlist',
      created_at: new Date(Date.now() - AUDIT_RETENTION_MS - 86_400_000),
    })
    expect((await GET_AUDIT(routeRequest('/api/audit', { as: PARENT }))).status).toBe(200)
    expect(d1.count('AuditLog', 'id = ?', 'auditint-old')).toBe(0)
  })

  it('two parents toggling different features at once: both changes persist, one audit row each', async () => {
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ travel: false, pickups: false }), FAM)
    const patch = (userId: string, key: string) =>
      asUser(userId, () => PATCH_FEATURES(routeRequest('/api/family/features', { as: userId, method: 'PATCH', body: { key, enabled: true } })))
    const [a, b] = await Promise.all([patch(PARENT, 'travel'), patch(PARENT2, 'pickups')])
    expect([a.status, b.status]).toEqual([200, 200])

    const features = JSON.parse(d1.get<{ f: string }>('SELECT features AS f FROM "Family" WHERE id = ?', FAM)!.f)
    expect(features).toMatchObject({ travel: true, pickups: true })
    const rows = d1.all<{ action: string; target_id: string; actor_user_id: string }>(
      'SELECT action, target_id, actor_user_id FROM "AuditLog" WHERE family_id = ? AND target_type = ?',
      FAM,
      'feature',
    )
    expect(rows.map((r) => [r.action, r.target_id, r.actor_user_id]).sort()).toEqual([
      ['feature.turned_on', 'pickups', PARENT2],
      ['feature.turned_on', 'travel', PARENT],
    ])
  })

  it('board settings: a no-op or resubmitted value writes no audit row; a real change writes one', async () => {
    const count = () => audits('action = ?', 'board_settings.changed')
    const current = idle()
    for (const body of [{ weather: {} }, { display: { idleMinutes: current } }, { memberColors: {} }]) {
      expect((await patchBoard(PARENT, body)).status).toBe(200)
    }
    expect(count()).toBe(0)
    const next = current === 15 ? 10 : 15
    expect((await patchBoard(PARENT, { display: { idleMinutes: next } })).status).toBe(200)
    expect(count()).toBe(1)
    await patchBoard(PARENT, { display: { idleMinutes: next } })
    expect(count()).toBe(1)
  })

  it("board settings: a no-op overlapping another parent's change never records that change as its own", async () => {
    const next = idle() === 30 ? 5 : 30
    const [a, b] = await Promise.all([
      patchBoard(PARENT, { weather: {} }),
      patchBoard(PARENT2, { display: { idleMinutes: next } }),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    const rows = d1.all<{ actor_user_id: string }>('SELECT actor_user_id FROM "AuditLog" WHERE family_id = ? AND action = ?', FAM, 'board_settings.changed')
    expect(rows.map((r) => r.actor_user_id)).toEqual([PARENT2])
  })

  it('two parents renaming the same tablet at once: each row names the label it replaced', async () => {
    const DEVICE = 'auditint-device'
    addDevice(DEVICE)
    const rename = (as: string, label: string) =>
      PATCH_DEVICE(routeRequest(`/api/family/devices/${DEVICE}`, { as, method: 'PATCH', body: { label } }), params({ id: DEVICE }))
    const results = await Promise.all([rename(PARENT, 'Hall'), rename(PARENT2, 'Fridge'), rename(PARENT, 'Fridge')])
    expect(results.map((r) => r.status)).toEqual([200, 200, 200])

    const rows = d1.all<{ summary: string }>(
      'SELECT summary FROM "AuditLog" WHERE family_id = ? AND action = ? AND target_id = ? ORDER BY created_at, rowid',
      FAM,
      'device.renamed',
      DEVICE,
    )
    const final = d1.get<{ label: string }>('SELECT label FROM "HouseholdDevice" WHERE id = ?', DEVICE)!
    // One chain from "Kitchen" to the final label; a rename to the label the
    // tablet already has writes no row.
    expect(rows.length).toBeGreaterThan(0)
    let label = 'Kitchen'
    for (const row of rows) {
      const m = /^Renamed the tablet “(.+)” to “(.+)”$/.exec(row.summary)
      expect(m?.[1]).toBe(label)
      expect(m?.[2]).not.toBe(label)
      label = m![2]
    }
    expect(label).toBe(final.label)
  })

  it('a rename overlapping a removal: the removal row names the label the tablet ended with', async () => {
    const DEVICE = 'auditint-device-revoke'
    addDevice(DEVICE)
    await Promise.all([
      PATCH_DEVICE(routeRequest(`/api/family/devices/${DEVICE}`, { as: PARENT, method: 'PATCH', body: { label: 'Hall' } }), params({ id: DEVICE })),
      REVOKE_DEVICE(routeRequest(`/api/family/devices/${DEVICE}/revoke`, { as: PARENT2, method: 'POST', body: {} }), params({ id: DEVICE })),
    ])
    const final = d1.get<{ label: string; revoked_at: number | null }>('SELECT label, revoked_at FROM "HouseholdDevice" WHERE id = ?', DEVICE)!
    expect(final.revoked_at).not.toBeNull()
    const removed = d1.all<{ summary: string }>('SELECT summary FROM "AuditLog" WHERE family_id = ? AND action = ? AND target_id = ?', FAM, 'device.removed', DEVICE)
    expect(removed).toHaveLength(1)
    expect(removed[0].summary).toContain(`“${final.label}”`)
  })

  it("deleting a member keeps the household's rows without an actor; deleting the household deletes only its history", async () => {
    d1.insert('AuditLog', [
      { id: 'auditint-sam', family_id: FAM, actor_user_id: PARENT2, actor_kind: 'person', action: 'feature.turned_on', target_type: 'feature', target_id: 'wishlist', summary: 'Turned on Wishlist' },
      { id: 'auditint-other', family_id: FAM2, actor_user_id: OTHER, actor_kind: 'person', action: 'feature.turned_on', target_type: 'feature', target_id: 'wishlist', summary: 'Other' },
    ])
    d1.run('DELETE FROM "User" WHERE id = ?', PARENT2)
    expect(d1.get('SELECT actor_user_id FROM "AuditLog" WHERE id = ?', 'auditint-sam')).toEqual({ actor_user_id: null })

    d1.run('DELETE FROM "User" WHERE family_id = ?', FAM)
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM)
    expect(d1.count('AuditLog', 'family_id = ?', FAM)).toBe(0)
    expect(d1.count('AuditLog', 'family_id = ?', FAM2)).toBe(1)
  })
})
