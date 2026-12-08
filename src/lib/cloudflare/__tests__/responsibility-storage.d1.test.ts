// Responsibility target continuity and identity retirement on D1 (ported from
// the PostgreSQL src/lib/__tests__/responsibility-storage.integration.test.ts).
// The D1 source of a target is (responsibility_generation, responsibility_epoch),
// plus the root's pair for a recurring child; the 0008 triggers advance the
// epoch on material edits and identity changes and retire metadata rows.
//
// Not ported (D1 differs): the Postgres CHECK constraints refusing an
// ambiguous target (two target ids) and partial consent columns have no D1
// schema twin; writeD1Responsibility enforces both in the write path
// (covered by scripts/cloudflare/fixtures/responsibility.ts). The saturated
// epoch case: on D1 the epoch clamps at 2^31-1 and the target stays editable
// (asserted below); there is no separate UNAVAILABLE read refusal to assert.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'

const FAMILY = 'responsibility-qa-family'
const FOREIGN = 'responsibility-qa-family-other'
const PARENT = 'responsibility-qa-parent'
const BACKUP = 'responsibility-qa-backup'
const FOREIGN_USER = 'responsibility-qa-foreign'
const PROFILE = 'responsibility-qa-profile'
const MAX_EPOCH = 2147483647

type Source = { g: string; e: number }

describe('responsibility target continuity and identity retirement on D1', () => {
  let d1: SqliteD1
  let n = 0

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [FAMILY, FOREIGN].map((id) => ({ id, name: 'Isolated responsibility fixture', invite_code: `${id}-code` })))
    d1.insert('User', [
      [PARENT, FAMILY],
      [BACKUP, FAMILY],
      [FOREIGN_USER, FOREIGN],
    ].map(([id, family_id]) => ({ id, family_id, name: 'Fixture account', email: `${id}@example.invalid`, role: 'parent' })))
    d1.insert('HouseholdMember', { id: PROFILE, family_id: FAMILY, name: 'Fixture profile', role: 'child', age: 3 })
  })
  afterEach(() => d1.sql.close())

  const pickup = (id = `pickup-${++n}`) => {
    d1.insert('Pickup', { id, family_id: FAMILY, created_by: PARENT, assigned_to: PARENT, title: 'Fixture pickup', pickup_time: new Date('2026-10-24T15:00:00Z') })
    return id
  }
  const chore = (id: string, recurrenceId: string | null = null) => {
    d1.insert('Chore', {
      id,
      family_id: FAMILY,
      created_by: PARENT,
      assigned_to: PARENT,
      title: 'Fixture chore',
      due_date: new Date(recurrenceId === id ? '2026-10-23T00:00:00Z' : '2026-10-24T00:00:00Z'),
      recurrence_id: recurrenceId,
      is_template: recurrenceId === id,
    })
    return id
  }
  const source = (table: 'Pickup' | 'Chore', id: string) =>
    d1.get<Source>(`SELECT responsibility_generation AS g, responsibility_epoch AS e FROM "${table}" WHERE id = ?`, id)!
  const count = (id: string) => d1.count('ResponsibilityState', 'id = ?', id)
  const nameBackup = (pickupId: string, accountId = BACKUP) => {
    const id = `state-${++n}`
    d1.insert('ResponsibilityState', { id, family_id: FAMILY, pickup_id: pickupId, source_token: 'fixture-token', backup_account_id: accountId })
    return id
  }

  it('changes source on legacy edits away/back and on same-ID deletion/recreation', () => {
    const id = pickup()
    const first = source('Pickup', id)
    d1.run('UPDATE "Pickup" SET assigned_to = ? WHERE id = ?', BACKUP, id)
    d1.run('UPDATE "Pickup" SET assigned_to = ? WHERE id = ?', PARENT, id)
    const restored = source('Pickup', id)
    expect(restored).not.toEqual(first)
    expect(restored.e).toBe(first.e + 2)

    // A non-material write leaves the source alone.
    d1.run('UPDATE "Pickup" SET completed = completed WHERE id = ?', id)
    expect(source('Pickup', id)).toEqual(restored)

    d1.run('DELETE FROM "Pickup" WHERE id = ?', id)
    pickup(id)
    expect(source('Pickup', id).g).not.toBe(restored.g)
  })

  it('refuses rewriting a generation; moving a target between households retires its metadata', () => {
    const id = pickup()
    expect(() => d1.run('UPDATE "Pickup" SET responsibility_generation = ? WHERE id = ?', 'forged', id)).toThrow()
    const c = chore(`chore-${++n}`)
    expect(() => d1.run('UPDATE "Chore" SET responsibility_generation = ? WHERE id = ?', 'forged', c)).toThrow()
    d1.insert('ResponsibilityState', { id: 'state-moved', family_id: FAMILY, chore_id: c, source_token: 'fixture-token', coordinator_id: PARENT })
    const before = source('Chore', c)
    d1.run('UPDATE "Chore" SET family_id = ? WHERE id = ?', FOREIGN, c)
    expect(count('state-moved')).toBe(0)
    expect(source('Chore', c).e).toBeGreaterThan(before.e)
  })

  it("binds a child occurrence to material root edits without rewriting the child's domain row", () => {
    const root = chore('root-1', 'root-1')
    const child = chore('child-1', root)
    const before = d1.get('SELECT * FROM "Chore" WHERE id = ?', child)
    const rootBefore = source('Chore', root)
    d1.run('UPDATE "Chore" SET description = ? WHERE id = ?', 'Updated routine instructions', root)
    // The child's D1 source includes the root pair, which has advanced.
    expect(source('Chore', root).e).toBe(rootBefore.e + 1)
    expect(d1.get('SELECT * FROM "Chore" WHERE id = ?', child)).toEqual(before)
  })

  it('rejects a foreign-family backup through the composite foreign keys', () => {
    const id = pickup()
    expect(() => nameBackup(id, FOREIGN_USER)).toThrow()
    expect(d1.count('ResponsibilityState')).toBe(0)
  })

  it('retires named backup participation on member detachment and advances the source', () => {
    const id = pickup()
    const stateId = nameBackup(id)
    const before = source('Pickup', id)
    d1.run('UPDATE "User" SET family_id = NULL WHERE id = ?', BACKUP)
    expect(count(stateId)).toBe(0)
    expect(source('Pickup', id)).not.toEqual(before)
    expect(d1.get('SELECT assigned_to FROM "Pickup" WHERE id = ?', id)).toEqual({ assigned_to: PARENT })
  })

  it('retires profile participation on archiving, and target deletion cascades all metadata', () => {
    const id = chore(`profile-chore-${++n}`)
    const before = source('Chore', id)
    d1.insert('ResponsibilityState', { id: 'state-profile', family_id: FAMILY, chore_id: id, source_token: 'fixture-token', backup_member_id: PROFILE })
    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', Date.now(), PROFILE)
    expect(count('state-profile')).toBe(0)
    expect(source('Chore', id)).not.toEqual(before)

    const pickupId = pickup()
    const other = nameBackup(pickupId)
    d1.run('DELETE FROM "Pickup" WHERE id = ?', pickupId)
    expect(count(other)).toBe(0)
  })

  it('invalidates first pending confirmations on role changes even before a metadata row exists', () => {
    const id = pickup()
    d1.run('UPDATE "Pickup" SET assigned_to = ? WHERE id = ?', BACKUP, id)
    const before = source('Pickup', id)
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'teen', BACKUP)
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'parent', BACKUP)
    expect(source('Pickup', id)).not.toEqual(before)
  })

  it('clamps a saturated epoch while leaving ordinary target updates usable', () => {
    const id = pickup()
    d1.run('UPDATE "Pickup" SET responsibility_epoch = ? WHERE id = ?', MAX_EPOCH, id)
    expect(() => d1.run('UPDATE "Pickup" SET title = ? WHERE id = ?', 'Still editable', id)).not.toThrow()
    expect(source('Pickup', id).e).toBe(MAX_EPOCH)
    expect(() => d1.run('UPDATE "Pickup" SET responsibility_epoch = ? WHERE id = ?', MAX_EPOCH + 1, id)).toThrow()
  })
})
