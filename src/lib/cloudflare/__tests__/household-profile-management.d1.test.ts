// Name-only household profile commands on D1 (ported from the PostgreSQL
// src/lib/__tests__/household-profile-management.integration.test.ts) against
// manageD1HouseholdProfile and the real migrations (owner guards included).
// The input-boundary unit cases of the Postgres file need no database and are
// not repeated here.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { manageD1HouseholdProfile } from '../household-profiles'

jest.setTimeout(30_000)

const A = 'fx_profile_commands_a'
const B = 'fx_profile_commands_b'
const P = 'fx_profile_commands_parent'
const T = 'fx_profile_commands_teen'
const BP = 'fx_profile_commands_b_parent'
const actor = { userId: P, familyId: A, tokenVersion: 0 }
const key = 'profile_command_key_01'
const input = { action: 'create', name: 'Alex', age: 3 }
const now = new Date('2026-01-05T12:00:00Z')

describe('name-only household profile commands on D1', () => {
  let d1: SqliteD1

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [A, B].map((id) => ({ id, name: id, invite_code: id })))
    d1.insert('User', [
      { id: P, family_id: A, role: 'parent', name: P, email: `${P}@example.test` },
      { id: T, family_id: A, role: 'teen', name: T, email: `${T}@example.test` },
      { id: BP, family_id: B, role: 'parent', name: BP, email: `${BP}@example.test` },
    ])
  })
  afterEach(() => d1.sql.close())

  const run = (body: unknown, requestKey = key, person = actor, clock = now) =>
    manageD1HouseholdProfile(person, requestKey, body, clock, d1.db)
  const members = (familyId = A) => d1.count('HouseholdMember', 'family_id = ?', familyId)

  it('creates one child with no new account, link, invitation or notification', async () => {
    const counts = () => ['User', 'Notification', 'FamilyInvite', 'HouseholdMemberAccountLink'].map((t) => d1.count(t))
    const before = counts()
    const result = await run(input)
    expect(result.profile).toMatchObject({ name: 'Alex', role: 'child', age: 3, family_id: A, revision: 0, archived_at: null })
    expect(Object.keys(result.profile).sort()).toEqual(['age', 'archived_at', 'family_id', 'id', 'name', 'revision', 'role'])
    expect(counts()).toEqual(before)
    expect(d1.count('HouseholdMemberLegacyMapping', 'family_id = ?', A)).toBe(0)
  })

  it('creates explicit presentation roles without changing account authority', async () => {
    const parentProfile = await run({ action: 'create', name: 'Grandparent', role: 'parent', age: 67 }, 'profile_parent_key_01')
    const teenProfile = await run({ action: 'create', name: 'Taylor', role: 'teen', age: 15 }, 'profile_teen_key_01')
    expect(parentProfile.profile).toMatchObject({ role: 'parent', age: 67, family_id: A })
    expect(teenProfile.profile).toMatchObject({ role: 'teen', age: 15, family_id: A })
    expect(d1.count('User', 'family_id = ?', A)).toBe(2)
    expect((await run({ action: 'create', name: 'Grandparent', role: 'parent', age: 67 }, 'profile_parent_key_01')).replayed).toBe(true)
  })

  it('validates a role-only edit against the stored age and permits an explicit age clear', async () => {
    const child = await run(input, 'profile_role_child_key_01')
    await expect(
      run({ action: 'edit', id: child.profile.id, revision: 0, name: 'Alex', role: 'parent' }, 'profile_role_child_edit_key_01'),
    ).rejects.toMatchObject({ code: 'INVALID' })

    const adult = await run({ action: 'create', name: 'Morgan', role: 'parent', age: 67 }, 'profile_role_adult_key_01')
    await expect(
      run({ action: 'edit', id: adult.profile.id, revision: 0, name: 'Morgan', role: 'teen' }, 'profile_role_adult_edit_key_01'),
    ).rejects.toMatchObject({ code: 'INVALID' })
    const cleared = await run(
      { action: 'edit', id: adult.profile.id, revision: 0, name: 'Morgan', role: 'teen', age: null },
      'profile_role_adult_edit_key_02',
    )
    expect(cleared.profile).toMatchObject({ role: 'teen', age: null, revision: 1 })
  })

  it('converges duplicate creation to one effect and one replay record', async () => {
    const results = await Promise.all([run(input), run(input)])
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true])
    expect(results[0].profile).toEqual(results[1].profile)
    expect(members()).toBe(1)
    expect(d1.count('IdempotencyRecord', 'family_id = ?', A)).toBe(1)
    await expect(run({ ...input, name: 'Different' })).rejects.toMatchObject({ code: 'KEY_REUSED' })
  })

  it('refuses stale account authority before replay and rejects shared profile attribution as login', async () => {
    const result = await run(input)
    d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', P)
    await expect(run(input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(run(input, key, { ...actor, userId: result.profile.id })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    d1.run('UPDATE "User" SET token_version = 0, role = ? WHERE id = ?', 'teen', P)
    await expect(run(input)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('refuses teens and foreign households; foreign targets look absent', async () => {
    await expect(run(input, key, { ...actor, userId: T })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(run(input, key, { ...actor, familyId: B })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHORIZED/) })
    const foreign = await run(input, key, { userId: BP, familyId: B, tokenVersion: 0 })
    await expect(run({ action: 'archive', id: foreign.profile.id, revision: 0 }, 'profile_archive_key_01')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(members(B)).toBe(1)
    expect(members(A)).toBe(0)
  })

  it('edits with revision checks and archives without deleting the person or replay records', async () => {
    const created = await run(input)
    const edited = await run(
      { action: 'edit', id: created.profile.id, revision: 0, name: 'Alex Junior', role: 'teen', age: 15 },
      'profile_edit_key_01',
    )
    expect(edited.profile).toMatchObject({ name: 'Alex Junior', role: 'teen', age: 15, revision: 1 })
    await expect(run({ action: 'edit', id: created.profile.id, revision: 0, name: 'Stale' }, 'profile_edit_key_02')).rejects.toMatchObject({ code: 'CONFLICT' })
    const command = { action: 'archive', id: created.profile.id, revision: 1 }
    const archived = await run(command, 'profile_archive_key_01')
    expect(archived.profile).toMatchObject({ name: 'Alex Junior', revision: 2, archived_at: now.toISOString() })
    expect(d1.count('HouseholdMember', 'id = ?', created.profile.id)).toBe(1)
    expect((await run(command, 'profile_archive_key_01')).replayed).toBe(true)
    await expect(run({ action: 'edit', id: created.profile.id, revision: 2, name: 'Revive' }, 'profile_edit_key_03')).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('never archives a mapped account profile through name-only controls', async () => {
    const created = await run(input)
    d1.insert('HouseholdMemberLegacyMapping', { user_id: T, member_id: created.profile.id, family_id: A })
    await expect(run({ action: 'archive', id: created.profile.id, revision: 0 }, 'profile_archive_key_01')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(d1.count('HouseholdMemberLegacyMapping', 'user_id = ?', T)).toBe(1)
  })

  it('late replay after retention cannot create a second person', async () => {
    await run(input)
    await expect(run(input, key, actor, new Date(now.getTime() + IDEMPOTENCY_TTL_MS + 1))).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(members()).toBe(1)
  })

  it('rolls the person back when the replay-record write fails', async () => {
    d1.sql.exec(`CREATE TRIGGER profile_receipt_fail BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'injected replay write failure'); END`)
    await expect(run(input)).rejects.toThrow()
    expect(members()).toBe(0)
  })
})
