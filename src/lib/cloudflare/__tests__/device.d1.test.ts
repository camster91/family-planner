// Shared device (#240) on D1 (ported from the PostgreSQL
// src/lib/__tests__/device.integration.test.ts): single-use claims, capacity
// under concurrent issue, atomic replacement, FK behaviour, refresh-token
// rotation and reuse detection, "no plaintext token at rest" and the family
// cascade. Postgres proved capacity with `SELECT ... FOR UPDATE`; D1 proves it
// with guarded batches, so the assertions are on outcomes, not locks.
// scripts/cloudflare/fixtures/device-pairing.ts and device-sessions.ts cover
// more of the same surface in the workerd smoke.
import bcrypt from 'bcryptjs'
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { claimD1Pairing, confirmD1Pairing, createD1Pairing, issueD1PairedDevice } from '../device-pairing'
import { prepareD1DeviceSession, refreshD1DeviceSession, resolveD1DeviceAccess, startD1Elevation } from '../device-sessions'

const FAM = 'devd1-family'
const FAM2 = 'devd1-family-2'
const PARENT = 'devd1-parent'
const PARENT2 = 'devd1-parent-2'
const actorOf = (familyId: string, userId: string) => ({ familyId, userId, generation: 0 })
const now = () => new Date()

describe('shared device on D1', () => {
  let d1: SqliteD1
  let seq = 0

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: FAM, name: 'Device D1', invite_code: 'devd1-invite' },
      { id: FAM2, name: 'Device D1 2', invite_code: 'devd1-invite-2' },
    ])
    d1.insert('User', [
      { id: PARENT, email: 'p@devd1.test', name: 'P', role: 'parent', family_id: FAM },
      { id: PARENT2, email: 'p2@devd1.test', name: 'P2', role: 'parent', family_id: FAM2 },
    ])
  })
  afterEach(() => d1.sql.close())

  async function seedActiveDevices(familyId: string, n: number): Promise<string[]> {
    const ids: string[] = []
    for (let i = 0; i < n; i++) {
      const id = `devd1-seeded-${seq++}`
      d1.insert('HouseholdDevice', { id, family_id: familyId, label: `Tablet ${i}`, platform: 'web' })
      await d1.db.batch(prepareD1DeviceSession(d1.db, id, familyId, now()).statements)
      ids.push(id)
    }
    return ids
  }

  async function confirmedPairing(familyId = FAM, createdBy = PARENT, replacesDeviceId: string | null = null) {
    const actor = actorOf(familyId, createdBy)
    const created = await createD1Pairing(actor, { label: 'New tablet', now: now(), replacesDeviceId }, d1.db)
    if (!created.ok) throw new Error(`create failed: ${created.code}`)
    const claimed = await claimD1Pairing({ code: created.code, platform: 'web', appVersion: null, now: now() }, d1.db)
    if (!claimed.ok) throw new Error('claim failed')
    const confirmed = await confirmD1Pairing(actor, { pairingId: created.pairingId, digits: claimed.confirmDigits, now: now() }, d1.db)
    expect(confirmed).toEqual({ kind: 'confirmed', newly: true })
    return { ...created, claimToken: claimed.claimToken }
  }
  const active = (familyId: string) => d1.count('HouseholdDevice', 'family_id = ? AND revoked_at IS NULL', familyId)

  it('a code is single use under concurrency (parallel claims -> one success)', async () => {
    const created = await createD1Pairing(actorOf(FAM, PARENT), { label: 'Tab', now: now() }, d1.db)
    if (!created.ok) throw new Error('create failed')
    const results = await Promise.all(
      Array.from({ length: 6 }, () => claimD1Pairing({ code: created.code, platform: 'android', appVersion: '1.0', now: now() }, d1.db)),
    )
    expect(results.filter((r) => r.ok)).toHaveLength(1)
  })

  it('two concurrent issues with one slot left create exactly one device', async () => {
    const a = await confirmedPairing()
    const b = await confirmedPairing()
    await seedActiveDevices(FAM, 4)
    const results = await Promise.all([a.claimToken, b.claimToken].map((t) => issueD1PairedDevice(t, now(), d1.db)))
    expect(results.map((r) => r.kind).sort()).toEqual(['limit', 'paired'])
    expect(active(FAM)).toBe(5)
  })

  it('a replacing pairing works at the limit: the old tablet is revoked in the issuing batch', async () => {
    const ids = await seedActiveDevices(FAM, 5)
    expect(await createD1Pairing(actorOf(FAM, PARENT), { label: 'x', now: now() }, d1.db)).toEqual({ ok: false, code: 'DEVICE_LIMIT_REACHED' })
    const a = await confirmedPairing(FAM, PARENT, ids[0])
    const issued = await issueD1PairedDevice(a.claimToken, now(), d1.db)
    expect(issued).toMatchObject({ kind: 'paired', replacedDeviceId: ids[0] })
    expect(d1.get('SELECT revoke_reason, revoked_by FROM "HouseholdDevice" WHERE id = ?', ids[0])).toEqual({ revoke_reason: 'replaced', revoked_by: PARENT })
    expect(d1.count('DeviceSession', 'device_id = ? AND revoked_at IS NULL', ids[0])).toBe(0)
    expect(active(FAM)).toBe(5)
  })

  it('a replacing issue that would still exceed the limit leaves the old tablet active', async () => {
    const ids = await seedActiveDevices(FAM, 5)
    const a = await confirmedPairing(FAM, PARENT, ids[0])
    // Something else fills the freed slot before issue (bypassing capacity on purpose).
    await seedActiveDevices(FAM, 1)
    expect(await issueD1PairedDevice(a.claimToken, now(), d1.db)).toEqual({ kind: 'limit' })
    // The old tablet was not left revoked without a replacement.
    expect(d1.get('SELECT revoked_at FROM "HouseholdDevice" WHERE id = ?', ids[0])).toEqual({ revoked_at: null })
    expect(d1.get<{ cancelled_at: number | null }>('SELECT cancelled_at FROM "DevicePairing" WHERE id = ?', a.pairingId)!.cancelled_at).not.toBeNull()
  })

  it('deleting a replaced tablet row leaves the pairing (FK SET NULL)', async () => {
    const ids = await seedActiveDevices(FAM, 1)
    const created = await createD1Pairing(actorOf(FAM, PARENT), { label: 'x', now: now(), replacesDeviceId: ids[0] }, d1.db)
    if (!created.ok) throw new Error('create failed')
    d1.run('DELETE FROM "DeviceSession" WHERE device_id = ?', ids[0])
    d1.run('DELETE FROM "HouseholdDevice" WHERE id = ?', ids[0])
    expect(d1.get('SELECT replaces_device_id FROM "DevicePairing" WHERE id = ?', created.pairingId)).toEqual({ replaces_device_id: null })
  })

  it('the same pairing issued concurrently mints one device', async () => {
    const a = await confirmedPairing()
    const results = await Promise.all([1, 2, 3].map(() => issueD1PairedDevice(a.claimToken, now(), d1.db)))
    expect(results.filter((r) => r.kind === 'paired')).toHaveLength(1)
    expect(d1.count('HouseholdDevice', 'family_id = ?', FAM)).toBe(1)
  })

  it('concurrent pairing creation never over-reserves capacity', async () => {
    await seedActiveDevices(FAM, 3)
    const results = await Promise.all(Array.from({ length: 4 }, () => createD1Pairing(actorOf(FAM, PARENT), { label: 'x', now: now() }, d1.db)))
    expect(results.filter((r) => r.ok)).toHaveLength(2)
    expect(d1.count('DevicePairing', 'family_id = ? AND cancelled_at IS NULL AND device_id IS NULL', FAM)).toBe(2)
  })

  it('stores no plaintext token, rotates, detects reuse, and cascades on family deletion', async () => {
    const a = await confirmedPairing()
    const issued = await issueD1PairedDevice(a.claimToken, now(), d1.db)
    if (issued.kind !== 'paired') throw new Error('issue failed')
    const deviceId = issued.device.id

    // Two refreshes racing with the same token: one rotates, the other lands in
    // the grace path; the device stays active.
    const racing = await Promise.all([
      refreshD1DeviceSession(issued.tokens.refreshToken, now(), d1.db),
      refreshD1DeviceSession(issued.tokens.refreshToken, now(), d1.db),
    ])
    expect(racing.every((r) => r.ok)).toBe(true)
    expect(d1.get('SELECT revoked_at FROM "HouseholdDevice" WHERE id = ?', deviceId)).toEqual({ revoked_at: null })

    // Elevation and a PIN, then scan every device table for plaintext.
    d1.insert('ParentElevationPin', { user_id: PARENT, family_id: FAM, pin_hash: bcrypt.hashSync('482913', 4) })
    const elevation = await startD1Elevation({ deviceId, parentId: PARENT, tokenVersion: 0, method: 'pin', now: now() }, d1.db)
    expect(elevation?.token).toMatch(/^fpd1_e_/)
    for (const table of ['HouseholdDevice', 'DeviceSession', 'DevicePairing', 'DeviceAuditEvent', 'AuditLog', 'ParentElevationPin']) {
      const rows = d1.all(`SELECT * FROM "${table}"`)
      const text = JSON.stringify(rows)
      expect([table, text.includes('fpd1_') || text.includes('482913')]).toEqual([table, false])
    }

    // Use whichever successor is live, then replay the original -> reuse -> revoked.
    const live = await Promise.all(racing.map((r) => (r.ok ? resolveD1DeviceAccess({ access: r.tokens.accessToken }, now(), d1.db) : null)))
    expect(live.some((r) => r?.ok)).toBe(true)
    const latest = racing[1].ok ? racing[1].tokens : null
    // Past the reuse grace window, replaying the original refresh token is reuse.
    const later = new Date(Date.now() + 10 * 60_000)
    const replay = await refreshD1DeviceSession(issued.tokens.refreshToken, later, d1.db)
    expect(replay).toMatchObject({ ok: false, code: 'DEVICE_REVOKED' })
    expect(d1.get('SELECT revoke_reason FROM "HouseholdDevice" WHERE id = ?', deviceId)).toEqual({ revoke_reason: 'token_reuse' })
    expect(d1.count('DeviceAuditEvent', 'device_id = ? AND type = ?', deviceId, 'device.token_reuse_detected')).toBe(1)
    if (latest) expect(await refreshD1DeviceSession(latest.refreshToken, later, d1.db)).toMatchObject({ code: 'DEVICE_REVOKED' })

    // Family deletion cascades the device, its sessions, pairings and PINs.
    const other = await confirmedPairing(FAM2, PARENT2)
    const otherIssued = await issueD1PairedDevice(other.claimToken, now(), d1.db)
    if (otherIssued.kind !== 'paired') throw new Error('issue failed')
    d1.run('DELETE FROM "Family" WHERE id = ?', FAM2)
    expect(await resolveD1DeviceAccess({ access: otherIssued.tokens.accessToken }, now(), d1.db)).toMatchObject({ code: 'DEVICE_SESSION_INVALID' })
    for (const table of ['DeviceSession', 'HouseholdDevice', 'DevicePairing']) expect([table, d1.count(table, 'family_id = ?', FAM2)]).toEqual([table, 0])
    // The other household's device is untouched by that deletion.
    expect(d1.count('HouseholdDevice', 'family_id = ?', FAM)).toBe(1)
  })
})
