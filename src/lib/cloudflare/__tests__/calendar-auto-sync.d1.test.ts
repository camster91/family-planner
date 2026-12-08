// Stale two-way calendar refresh on D1 (calendar-auto-sync.ts): which
// connections are picked, the bounded batch, household isolation, one
// failure never stopping the others, the overlap lease, health recording and
// content-minimal logs. The provider is the in-memory fake; no network.
import { useD1 } from '@/__tests__/helpers/d1-harness'
import { encryptToken, tokenAad } from '@/lib/calendar-sync/token-crypto'
import { ProviderHttpError } from '@/lib/calendar-sync/http'
import { clearSyncEnv, FakeOAuth, FakeProvider, setSyncEnv, TEST_CONFIG } from '@/lib/calendar-sync/__tests__/fakes'
import {
  CALENDAR_AUTO_SYNC_STALE_MS,
  isCalendarAutoSyncEnabled,
  refreshStaleD1CalendarConnections,
} from '../calendar-auto-sync'
import { syncD1CalendarConnectionExclusive } from '../calendar-two-way-sync'

const familyA = 'autosync-family-a'
const familyB = 'autosync-family-b'
const parentA = 'autosync-parent-a'
const parentB = 'autosync-parent-b'
const HOUR = 3600000
const inDays = (d: number) => new Date(Date.now() + d * 86400000)

describe('isCalendarAutoSyncEnabled', () => {
  it('is on only for exactly "1"', () => {
    expect(isCalendarAutoSyncEnabled({})).toBe(false)
    for (const value of ['', '0', 'true', 'yes', ' 1', '1 ', 'on']) {
      expect(isCalendarAutoSyncEnabled({ CALENDAR_AUTO_SYNC_ENABLED: value })).toBe(false)
    }
    expect(isCalendarAutoSyncEnabled({ CALENDAR_AUTO_SYNC_ENABLED: '1' })).toBe(true)
  })
})

describe('refreshStaleD1CalendarConnections on D1', () => {
  const d1 = useD1()
  let providers: Map<string, FakeProvider>
  let deps: any
  let info: jest.SpyInstance
  let warn: jest.SpyInstance

  beforeAll(() => setSyncEnv())
  afterAll(() => clearSyncEnv())

  beforeEach(() => {
    info = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    d1.seed.household({
      id: familyA,
      features: { calendar: true },
      members: [{ id: parentA, role: 'parent' }],
    })
    d1.seed.household({ id: familyB, features: { calendar: true }, members: [{ id: parentB, role: 'parent' }] })
    // One fake calendar per household, so isolation is visible.
    providers = new Map([
      [familyA, new FakeProvider()],
      [familyB, new FakeProvider()],
    ])
    deps = {
      database: d1.db,
      adapterFor: () => {
        throw new Error('replaced per connection below')
      },
      oauthFor: () => new FakeOAuth(),
      configFor: () => TEST_CONFIG,
    }
  })
  afterEach(() => jest.restoreAllMocks())

  // Route each sync to its household's fake calendar.
  const syncPerHousehold: typeof syncD1CalendarConnectionExclusive = (actor, id, syncDeps) =>
    syncD1CalendarConnectionExclusive(actor, id, { ...syncDeps, adapterFor: () => providers.get(actor.familyId)! })

  let seq = 0
  // One connection per member and provider, so each connection gets its own
  // owner in the household (a parent unless `role` says otherwise).
  function connect(fid: string, extra: Record<string, unknown> = {}, role: 'parent' | 'teen' = 'parent') {
    const id = `autosync-conn-${++seq}`
    const uid = `${id}-owner`
    d1.seed.user({ id: uid, role, family_id: fid })
    d1.insert('CalendarConnection', {
      id,
      family_id: fid,
      user_id: uid,
      provider: 'google',
      calendar_id: 'primary',
      calendar_name: 'Home',
      access_token_enc: encryptToken('ACCESS', tokenAad.access(fid)),
      refresh_token_enc: encryptToken('REFRESH', tokenAad.refresh(fid)),
      token_expires_at: Date.now() + HOUR,
      status: 'ok',
      ...extra,
    })
    return id
  }
  const conn = (id: string) =>
    d1.get<{ status: string; last_synced_at: number | null; failure_count: number; last_success_at: number | null }>(
      'SELECT status, last_synced_at, failure_count, last_success_at FROM "CalendarConnection" WHERE id = ?',
      id,
    )!
  const titles = (fid: string) =>
    d1.all<{ title: string }>('SELECT title FROM "Event" WHERE family_id = ? ORDER BY title', fid).map((r) => r.title)
  const old = (hours: number) => Date.now() - hours * HOUR

  it('syncs only stale, ready connections owned by a parent, each into its own household', async () => {
    providers.get(familyA)!.remoteUpsert('a1', { title: 'Swim', start: inDays(2) })
    providers.get(familyB)!.remoteUpsert('b1', { title: 'Soccer', start: inDays(2) })
    const staleA = connect(familyA, { last_synced_at: old(30) })
    const neverB = connect(familyB, { last_synced_at: null, status: 'pending' })
    const fresh = connect(familyA, { last_synced_at: old(1) })
    const reauth = connect(familyA, { last_synced_at: old(30), status: 'reauth_required' })
    const noCalendar = connect(familyA, { last_synced_at: old(30), calendar_id: null })
    const teenOwned = connect(familyA, { last_synced_at: old(30) }, 'teen')

    const report = await refreshStaleD1CalendarConnections({ ...deps, sync: syncPerHousehold })

    expect(report).toEqual({ considered: 2, synced: 2, skipped: 0, failed: 0, statuses: { ok: 2 } })
    expect(conn(staleA)).toMatchObject({ status: 'ok', failure_count: 0 })
    expect(conn(staleA).last_synced_at).toBeGreaterThan(old(1))
    expect(conn(neverB).status).toBe('ok')
    expect(conn(fresh).last_synced_at).toBeLessThan(old(0.5))
    expect(conn(reauth)).toMatchObject({ status: 'reauth_required' })
    expect(conn(reauth).last_synced_at).toBeLessThan(old(29))
    expect(conn(noCalendar).last_synced_at).toBeLessThan(old(29))
    expect(conn(teenOwned).last_synced_at).toBeLessThan(old(29))
    // Each household got only its own calendar's events.
    expect(titles(familyA)).toEqual(['Swim'])
    expect(titles(familyB)).toEqual(['Soccer'])
  })

  it('takes a bounded batch, stalest first, and the next run picks up the rest', async () => {
    const oldest = connect(familyA, { last_synced_at: old(72) })
    const never = connect(familyB, { last_synced_at: null })
    const newer = connect(familyA, { last_synced_at: old(20) })

    const first = await refreshStaleD1CalendarConnections({ ...deps, sync: syncPerHousehold, limit: 2 })
    expect(first).toMatchObject({ considered: 2, synced: 2 })
    expect(conn(never).last_synced_at).not.toBeNull()
    expect(conn(oldest).last_synced_at).toBeGreaterThan(old(1))
    expect(conn(newer).last_synced_at).toBeLessThan(old(19))

    const second = await refreshStaleD1CalendarConnections({ ...deps, sync: syncPerHousehold, limit: 2 })
    expect(second).toMatchObject({ considered: 1, synced: 1 })
    expect(conn(newer).last_synced_at).toBeGreaterThan(old(1))
  })

  it('one failing connection never stops the others, and health is recorded', async () => {
    const broken = connect(familyA, { last_synced_at: old(48) })
    const thrown = connect(familyA, { last_synced_at: old(40) })
    const healthy = connect(familyB, { last_synced_at: old(30) })
    providers.get(familyA)!.failNext = new ProviderHttpError('network', null)
    const failingPull: typeof syncD1CalendarConnectionExclusive = (actor, id, syncDeps) =>
      id === thrown ? Promise.reject(new TypeError('database went away')) : syncPerHousehold(actor, id, syncDeps)

    const report = await refreshStaleD1CalendarConnections({ ...deps, sync: failingPull })

    expect(report).toEqual({ considered: 3, synced: 2, skipped: 0, failed: 1, statuses: { error: 1, ok: 1 } })
    expect(conn(broken)).toMatchObject({ status: 'error', failure_count: 1 })
    expect(conn(healthy)).toMatchObject({ status: 'ok', failure_count: 0 })
    expect(conn(thrown).last_synced_at).toBeLessThan(old(39))
  })

  it('an overlapping run skips connections another run already leased', async () => {
    connect(familyA, { last_synced_at: old(30) })
    connect(familyB, { last_synced_at: old(30) })
    // A sync that writes nothing, so both runs see the same stale rows.
    const calls: string[] = []
    const noop: typeof syncD1CalendarConnectionExclusive = async (_actor, id) => {
      calls.push(id)
      return { status: 'ok', pulled: { created: 0, updated: 0, deleted: 0 }, pushed: { created: 0, updated: 0, deleted: 0 }, conflicts: 0, resynced: false }
    }
    expect(await refreshStaleD1CalendarConnections({ ...deps, sync: noop })).toMatchObject({ considered: 2, synced: 2 })
    expect(await refreshStaleD1CalendarConnections({ ...deps, sync: noop })).toMatchObject({ considered: 2, synced: 0, skipped: 2 })
    expect(calls).toHaveLength(2)
    // After the lease window the connections are eligible again.
    const later = new Date(Date.now() + CALENDAR_AUTO_SYNC_STALE_MS + HOUR)
    expect(await refreshStaleD1CalendarConnections({ ...deps, sync: noop, now: later })).toMatchObject({ synced: 2 })
  })

  it('stops starting new syncs once the time budget is spent', async () => {
    connect(familyA, { last_synced_at: old(30) })
    connect(familyB, { last_synced_at: old(29) })
    let t = 0
    const report = await refreshStaleD1CalendarConnections({
      ...deps,
      sync: syncPerHousehold,
      timeBudgetMs: 1000,
      clock: () => {
        const now = t
        t += 600
        return now
      },
    })
    expect(report).toMatchObject({ considered: 2, synced: 1, skipped: 1 })
  })

  it('does nothing when no provider is configured', async () => {
    const id = connect(familyA, { last_synced_at: old(30) })
    const sync = jest.fn()
    const report = await refreshStaleD1CalendarConnections({ ...deps, configFor: () => null, sync })
    expect(report).toEqual({ considered: 0, synced: 0, skipped: 0, failed: 0, statuses: {} })
    expect(sync).not.toHaveBeenCalled()
    expect(conn(id).last_synced_at).toBeLessThan(old(29))
  })

  it('logs counts and error identities only, never ids or names', async () => {
    const a = connect(familyA, { last_synced_at: old(30) })
    const b = connect(familyB, { last_synced_at: old(30) })
    const throwing: typeof syncD1CalendarConnectionExclusive = async (actor) => {
      throw new Error(`secret detail for ${actor.userId}`)
    }
    await refreshStaleD1CalendarConnections({ ...deps, sync: throwing })
    const lines = [...info.mock.calls, ...warn.mock.calls].map((call) => call.join(' ')).join('\n')
    expect(lines).toContain('calendar_auto_sync.finished')
    expect(lines).toContain('calendar_auto_sync.connection_failed')
    for (const secret of [a, b, `${a}-owner`, `${b}-owner`, familyA, familyB, 'secret detail', 'Home', 'primary']) {
      expect(lines).not.toContain(secret)
    }
  })
})
