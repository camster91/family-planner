// Two-way calendar sync persistence on D1 (#264; ported from the PostgreSQL
// src/lib/calendar-sync/__tests__/sync.integration.test.ts): unique link keys,
// the ON DELETE SET NULL tombstone, last-writer-wins on updated_at, push-all
// household scoping, disconnect and family cascades, the six-connection
// household limit, a calendar change superseding a running sync, and single-use
// OAuth state. The provider is the in-memory fake; no network.
import { useD1 } from '@/__tests__/helpers/d1-harness'
import { encryptToken, tokenAad } from '@/lib/calendar-sync/token-crypto'
import { clearSyncEnv, FakeOAuth, FakeProvider, setSyncEnv, TEST_CONFIG } from '@/lib/calendar-sync/__tests__/fakes'
import {
  changeD1CalendarConnection,
  clearD1CalendarConnection,
  commitD1CalendarConnection,
} from '../calendar-connections'
import { consumeD1OAuthState, createD1OAuthState } from '../calendar-oauth-state'
import { syncD1CalendarConnection } from '../calendar-two-way-sync'

const familyId = 'calsync-d1-family'
const otherFamilyId = 'calsync-d1-family-2'
const parentId = 'calsync-d1-parent'
const otherParentId = 'calsync-d1-parent-2'
const HOUR = 3600000
const inDays = (d: number) => new Date(Date.now() + d * 86400000)
const actorFor = (userId: string, fid: string) => ({ userId, familyId: fid, role: 'parent', generation: 0 })
const actor = actorFor(parentId, familyId)
const otherActor = actorFor(otherParentId, otherFamilyId)

describe('calendar two-way sync persistence on D1', () => {
  const d1 = useD1()
  let provider: FakeProvider
  let deps: any

  beforeAll(() => setSyncEnv())
  afterAll(() => clearSyncEnv())

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    d1.seed.household({ id: familyId, features: { calendar: true }, members: [{ id: parentId, role: 'parent' }] })
    d1.seed.household({ id: otherFamilyId, features: { calendar: true }, members: [{ id: otherParentId, role: 'parent' }] })
    provider = new FakeProvider()
    deps = {
      database: d1.db,
      adapterFor: () => provider,
      oauthFor: () => new FakeOAuth(),
      configFor: () => TEST_CONFIG,
    }
  })
  afterEach(() => jest.restoreAllMocks())

  let seq = 0
  function connect(fid = familyId, uid = parentId, pushMode = 'linked') {
    const id = `calsync-d1-conn-${++seq}`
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
      push_mode: pushMode,
    })
    return id
  }
  const eventByTitle = (title: string) =>
    d1.get<{ id: string; title: string; updated_at: number }>('SELECT id, title, updated_at FROM "Event" WHERE family_id = ? AND title = ?', familyId, title)!

  it('imports idempotently and the unique keys block duplicate links', async () => {
    const conn = connect()
    provider.remoteUpsert('r1', { title: 'Swim', start: inDays(2) })
    provider.remoteUpsert('r2', { title: 'Piano', start: inDays(3) })

    expect(await syncD1CalendarConnection(actor, conn, deps)).toMatchObject({ status: 'ok', pulled: { created: 2 } })
    await syncD1CalendarConnection(actor, conn, deps)
    d1.run('UPDATE "CalendarConnection" SET sync_cursor = NULL WHERE id = ?', conn)
    await syncD1CalendarConnection(actor, conn, deps)
    expect(d1.count('Event', 'source_connection_id = ?', conn)).toBe(2)
    expect(d1.count('CalendarEventLink', 'connection_id = ?', conn)).toBe(2)

    const link = d1.get<{ event_id: string; external_id: string }>('SELECT event_id, external_id FROM "CalendarEventLink" WHERE connection_id = ? LIMIT 1', conn)!
    expect(() => d1.insert('CalendarEventLink', { id: 'dup-ext', family_id: familyId, connection_id: conn, external_id: link.external_id })).toThrow()
    expect(() => d1.insert('CalendarEventLink', { id: 'dup-evt', family_id: familyId, connection_id: conn, event_id: link.event_id, external_id: 'other' })).toThrow()
    // NULL event_id tombstones do not collide with each other.
    d1.insert('CalendarEventLink', { id: 'tomb-1', family_id: familyId, connection_id: conn, event_id: null, external_id: 't1' })
    d1.insert('CalendarEventLink', { id: 'tomb-2', family_id: familyId, connection_id: conn, event_id: null, external_id: 't2' })
  })

  it('a local delete becomes a tombstone (FK SET NULL) and is pushed; local edits push by updated_at', async () => {
    const conn = connect()
    provider.remoteUpsert('r1', { title: 'Swim', start: inDays(2) }, new Date(Date.now() - HOUR))
    provider.remoteUpsert('r2', { title: 'Piano', start: inDays(3) }, new Date(Date.now() - HOUR))
    await syncD1CalendarConnection(actor, conn, deps)

    // D1 has no @updatedAt: app writes stamp updated_at themselves, as here.
    const swim = eventByTitle('Swim')
    d1.run('UPDATE "Event" SET title = ?, updated_at = ? WHERE id = ?', 'Swim lessons', Date.now(), swim.id)
    const piano = eventByTitle('Piano')
    d1.run('DELETE FROM "Event" WHERE id = ?', piano.id)
    expect(d1.get<{ event_id: string | null }>('SELECT event_id FROM "CalendarEventLink" WHERE connection_id = ? AND external_id = ?', conn, 'r2')!.event_id).toBeNull()

    const res = await syncD1CalendarConnection(actor, conn, deps)
    expect(res).toMatchObject({ status: 'ok', pushed: { updated: 1, deleted: 1 } })
    expect(provider.items.get('r1')!.ev.title).toBe('Swim lessons')
    expect(provider.items.get('r2')!.ev.deleted).toBe(true)
    expect(d1.count('CalendarEventLink', 'connection_id = ?', conn)).toBe(1)

    // Remote edit newer than the local row wins.
    provider.remoteUpsert('r1', { title: 'Swim (remote)' }, new Date(Date.now() + 60000))
    d1.run('UPDATE "Event" SET title = ?, updated_at = ? WHERE id = ?', 'Swim (local)', Date.now(), swim.id)
    const res2 = await syncD1CalendarConnection(actor, conn, deps)
    expect(res2).toMatchObject({ conflicts: 1 })
    expect(d1.get<{ title: string }>('SELECT title FROM "Event" WHERE id = ?', swim.id)!.title).toBe('Swim (remote)')
    expect(d1.get<{ conflicts_count: number }>('SELECT conflicts_count FROM "CalendarConnection" WHERE id = ?', conn)!.conflicts_count).toBe(1)
  })

  it("push_mode all pushes native events once and never other households' events", async () => {
    const conn = connect(familyId, parentId, 'all')
    d1.insert('Event', { id: 'calsync-d1-dentist', family_id: familyId, title: 'Dentist', start_time: inDays(4), end_time: new Date(inDays(4).getTime() + HOUR), created_by: parentId })
    d1.insert('Event', { id: 'calsync-d1-foreign', family_id: otherFamilyId, title: 'FOREIGN game', start_time: inDays(4), end_time: new Date(inDays(4).getTime() + HOUR), created_by: otherParentId })
    await syncD1CalendarConnection(actor, conn, deps)
    await syncD1CalendarConnection(actor, conn, deps)
    expect(provider.live().map((e) => e.title)).toEqual(['Dentist'])
    expect(d1.count('Event', 'family_id = ?', familyId)).toBe(1)
    // Another household cannot sync this connection at all.
    expect(await syncD1CalendarConnection(otherActor, conn, deps)).toBeNull()
  })

  it('disconnect removes imported events and links; family deletion cascades everything', async () => {
    const conn = connect()
    const other = connect(otherFamilyId, otherParentId)
    provider.remoteUpsert('r1', { title: 'Swim', start: inDays(2) })
    await syncD1CalendarConnection(actor, conn, deps)
    await syncD1CalendarConnection(otherActor, other, deps)

    expect(await clearD1CalendarConnection(actor, other, d1.db)).toBeNull()
    expect(await clearD1CalendarConnection(actor, conn, d1.db)).toBe(1)
    expect(d1.count('CalendarEventLink', 'connection_id = ?', conn)).toBe(0)
    expect(d1.count('Event', 'family_id = ?', otherFamilyId)).toBe(1)

    d1.insert('CalendarOAuthState', {
      id: 'calsync-d1-state', state_hash: 'h-calsync', family_id: otherFamilyId, user_id: otherParentId, provider: 'google',
      code_verifier_enc: 'x', expires_at: Date.now() + 60000,
    })
    d1.run('DELETE FROM "Family" WHERE id = ?', otherFamilyId)
    expect(d1.count('CalendarConnection', 'family_id = ?', otherFamilyId)).toBe(0)
    expect(d1.count('CalendarEventLink', 'family_id = ?', otherFamilyId)).toBe(0)
    expect(d1.count('CalendarOAuthState', 'family_id = ?', otherFamilyId)).toBe(0)
  })

  it('concurrent callback commits cannot exceed the household limit', async () => {
    const extra = Array.from({ length: 7 }, (_, i) => `calsync-d1-extra-${i}`)
    for (const id of extra) d1.insert('User', { id, email: `${id}@calsync.test`, name: id, role: 'parent', family_id: familyId })
    for (const id of extra.slice(0, 5)) connect(familyId, id)
    const data = { access_token_enc: 'x', refresh_token_enc: 'y', token_expires_at: null, status: 'pending' }
    const outcomes = await Promise.all(
      extra.slice(5).map((userId) => commitD1CalendarConnection(actorFor(userId, familyId), 'google', data, d1.db)),
    )
    expect(outcomes.sort()).toEqual(['created', 'limit'])
    expect(d1.count('CalendarConnection', 'family_id = ?', familyId)).toBe(6)
    // Re-connecting an existing member is still allowed at the limit.
    expect(await commitD1CalendarConnection(actorFor(extra[0], familyId), 'google', data, d1.db)).toBe('updated')
  })

  it("a calendar change during a sync blocks the stale run's inserts and cursor", async () => {
    const conn = connect()
    provider.remoteUpsert('r1', { title: 'Old calendar', start: inDays(2) })
    const realPull = provider.pull.bind(provider)
    provider.pull = async (...args: Parameters<FakeProvider['pull']>) => {
      const res = await realPull(...args)
      await changeD1CalendarConnection(actor, conn, { id: 'work', name: 'Work' }, d1.db)
      return res
    }
    expect(await syncD1CalendarConnection(actor, conn, deps)).toMatchObject({ status: 'superseded' })
    expect(d1.get('SELECT calendar_id, sync_cursor, generation, status FROM "CalendarConnection" WHERE id = ?', conn))
      .toEqual({ calendar_id: 'work', sync_cursor: null, generation: 1, status: 'pending' })
    expect(d1.count('Event', 'source_connection_id = ?', conn)).toBe(0)
    expect(d1.count('CalendarEventLink', 'connection_id = ?', conn)).toBe(0)
  })

  it('OAuth state is single use under concurrency', async () => {
    const started = await createD1OAuthState(actor, 'google', undefined, d1.db)
    expect(started?.state).toBeTruthy()
    const results = await Promise.all(
      [0, 1, 2, 3].map(() => consumeD1OAuthState(actor, { state: started!.state, provider: 'google', now: new Date() }, d1.db)),
    )
    expect(results.filter((r) => r.ok)).toHaveLength(1)
  })
})
