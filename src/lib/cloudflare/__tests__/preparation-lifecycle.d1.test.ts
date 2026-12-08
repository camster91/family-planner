// Event preparation scoped metadata and canonical lifecycle on D1 (ported from
// the PostgreSQL src/lib/event-preparation/__tests__/lifecycle.integration.test.ts).
// The trigger identity/revision/epoch guards themselves run in the schema smoke
// (scripts/cloudflare/fixtures/preparation-lifecycle.mjs); this suite covers the
// remaining cases: shared Today-board context scoping, copy provenance
// (readD1ParentPreparationContext), and the cascade/move/epoch behaviour.
import { useD1 } from '@/__tests__/helpers/d1-harness'
import { EVENT_PREPARATION_READY_ENV } from '@/lib/event-preparation/owner'
import { PREPARATION_COPY_ACTION, preparationCopyFactId, preparationOriginFact } from '@/lib/event-preparation/origin'
import { PROFILE_CHORE_ENABLE_ENV, PROFILE_CHORE_ROLLBACK_READY_ENV } from '@/lib/profile-chore-gates'
import { readD1ParentPreparationContext } from '../preparation-context'
import { readD1TodayBoard } from '../today-board'

const family = 'prep-d1-family'
const foreignFamily = 'prep-d1-family-2'
const parent = 'prep-d1-parent'
const foreignParent = 'prep-d1-parent-2'
const NOW = new Date('2026-10-21T16:00:00Z')
const KEYS = [EVENT_PREPARATION_READY_ENV, PROFILE_CHORE_ENABLE_ENV, PROFILE_CHORE_ROLLBACK_READY_ENV]

describe('event preparation scoped metadata and canonical lifecycle on D1', () => {
  const d1 = useD1()
  const prior = KEYS.map((key) => process.env[key])
  beforeAll(() => KEYS.forEach((key) => (process.env[key] = '1')))
  afterAll(() => KEYS.forEach((key, i) => (prior[i] === undefined ? delete process.env[key] : (process.env[key] = prior[i]))))

  beforeEach(() => {
    const features = { calendar: true, chores: true }
    d1.seed.household({ id: family, features, members: [{ id: parent, role: 'parent' }] })
    d1.seed.household({ id: foreignFamily, features, members: [{ id: foreignParent, role: 'parent' }] })
  })

  let n = 0
  function fixture() {
    const i = ++n
    const ids = { eventId: `prep-d1-event-${i}`, choreId: `prep-d1-chore-${i}`, planId: `prep-d1-plan-${i}`, stepId: `prep-d1-step-${i}` }
    d1.insert('Event', { id: ids.eventId, family_id: family, created_by: parent, title: 'Fixture event', start_time: new Date('2026-10-21T18:00:00Z'), end_time: new Date('2026-10-21T19:00:00Z') })
    d1.insert('Chore', { id: ids.choreId, family_id: family, created_by: parent, assigned_to: parent, title: 'Fixture task', due_date: new Date('2026-10-21T00:00:00Z'), frequency: 'once', points: 0 })
    d1.insert('EventPreparation', { id: ids.planId, family_id: family, event_id: ids.eventId, reviewed_event_source: 'a'.repeat(64) })
    d1.insert('EventPreparationStep', { id: ids.stepId, family_id: family, preparation_id: ids.planId, chore_id: ids.choreId, position: 1 })
    return ids
  }
  const one = <T>(sql: string, ...args: unknown[]) => d1.get<T>(sql, ...args)!
  const epoch = (eventId: string) => one<{ v: number }>('SELECT preparation_epoch AS v FROM "Event" WHERE id = ?', eventId).v
  const revision = (planId: string) => one<{ v: number }>('SELECT revision AS v FROM "EventPreparation" WHERE id = ?', planId).v
  const steps = (planId: string) => d1.count('EventPreparationStep', 'preparation_id = ?', planId)
  const shared = async (familyId: string, memberProtocol: 1 | 2) =>
    (await readD1TodayBoard({ familyId, now: NOW, memberProtocol, audience: 'device' }, d1.db)).data.sharedPreparationContext ?? {}

  it('limits shared context to exact current household tasks and active protocol-2 profiles', async () => {
    const { choreId } = fixture()
    expect(await shared(family, 1)).toEqual({ [choreId]: { eventTitle: 'Fixture event' } })
    expect(await shared(foreignFamily, 1)).toEqual({})

    d1.insert('HouseholdMember', { id: 'prep-d1-member', family_id: family, name: 'Fixture profile', role: 'child', age: 3 })
    d1.run('UPDATE "Chore" SET assigned_to = NULL, assigned_member_id = ? WHERE id = ?', 'prep-d1-member', choreId)
    expect(await shared(family, 1)).toEqual({})
    expect(await shared(family, 2)).toEqual({ [choreId]: { eventTitle: 'Fixture event' } })
    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', Date.now(), 'prep-d1-member')
    expect(await shared(family, 2)).toEqual({})
  })

  it('keeps copy provenance after detach, scopes it to its household, suppresses erased sources and rolls back failed facts', async () => {
    const { choreId, planId } = fixture()
    d1.insert('RoutineStack', { id: 'prep-d1-stack', family_id: family, label: 'Fixture source', fingerprint: 'f'.repeat(64), created_by: parent })
    d1.insert('Chore', { id: 'prep-d1-source', family_id: family, created_by: parent, assigned_to: parent, title: 'Fixture source step', due_date: new Date('2026-10-20T00:00:00Z'), routine_stack_id: 'prep-d1-stack', frequency: 'once', points: 0 })
    const origin = { stackId: 'prep-d1-stack', sourceChoreId: 'prep-d1-source', occurrenceDay: '2026-10-20' }
    const copiedAt = new Date('2026-10-22T12:00:00Z')
    const factId = preparationCopyFactId(family, choreId)
    const fact = () => d1.db.prepare('INSERT INTO Activity (id,family_id,user_id,type,title,metadata,created_at) VALUES (?,?,?,?,?,?,?)').bind(
      factId, family, parent, PREPARATION_COPY_ACTION, 'Routine step copied for preparation',
      JSON.stringify(preparationOriginFact.parse({ timeline: 1, actorKind: 'person', target: { kind: 'chore', id: choreId }, routineCopy: origin })),
      copiedAt.getTime())

    // The fact is written in the same batch as the copied task: a failed batch leaves nothing.
    await expect(d1.db.batch([fact(), d1.db.prepare('INSERT INTO "Chore" (id) VALUES (NULL)')])).rejects.toThrow()
    expect(d1.count('Activity', 'id = ?', factId)).toBe(0)
    await d1.db.batch([fact()])
    d1.run('DELETE FROM "EventPreparation" WHERE id = ?', planId)

    const scope = { userId: parent, familyId: family, role: 'parent', tokenVersion: 0, choreIds: [choreId] }
    expect((await readD1ParentPreparationContext(scope, d1.db)).origins).toEqual({
      [choreId]: { state: 'available', ...origin, copiedAt: copiedAt.toISOString(), label: 'Fixture source' },
    })
    expect((await readD1ParentPreparationContext({ ...scope, userId: foreignParent, familyId: foreignFamily }, d1.db)).origins).toEqual({})
    d1.run('UPDATE "Chore" SET member_subject_erased = 1 WHERE id = ?', 'prep-d1-source')
    expect((await readD1ParentPreparationContext(scope, d1.db)).origins).toEqual({
      [choreId]: { state: 'unavailable', copiedAt: copiedAt.toISOString() },
    })
    d1.run('UPDATE "Chore" SET member_subject_erased = 1 WHERE id = ?', choreId)
    expect((await readD1ParentPreparationContext(scope, d1.db)).origins).toEqual({})
  })

  it('event deletion removes metadata while keeping the canonical task and its status', () => {
    const { eventId, choreId, planId } = fixture()
    d1.run('DELETE FROM "Event" WHERE id = ?', eventId)
    expect(steps(planId)).toBe(0)
    expect(d1.get('SELECT status FROM "Chore" WHERE id = ? AND family_id = ?', choreId, family)).toEqual({ status: 'pending' })
  })

  it('plan deletion advances the Event preparation epoch, not the calendar material epoch', () => {
    const { eventId, choreId, planId } = fixture()
    const first = epoch(eventId)
    const material = one<{ v: number }>('SELECT schedule_epoch AS v FROM "Event" WHERE id = ?', eventId).v
    d1.run('DELETE FROM "EventPreparation" WHERE id = ?', planId)
    expect(epoch(eventId)).toBeGreaterThan(first)
    expect(one<{ v: number }>('SELECT schedule_epoch AS v FROM "Event" WHERE id = ?', eventId).v).toBe(material)
    expect(d1.count('Chore', 'id = ? AND family_id = ?', choreId, family)).toBe(1)
  })

  it('a canonical task cascade deletes only its link; reinsertion advances the plan and cannot revive an old layout', () => {
    const { eventId, choreId, planId, stepId } = fixture()
    const first = revision(planId)
    const before = epoch(eventId)
    d1.run('DELETE FROM "Chore" WHERE id = ?', choreId)
    expect(steps(planId)).toBe(0)
    expect(revision(planId)).toBe(first)
    expect(epoch(eventId)).toBe(before)
    d1.insert('Chore', { id: choreId, family_id: family, created_by: parent, assigned_to: parent, title: 'Recreated fixture task', due_date: new Date('2026-10-21T00:00:00Z'), frequency: 'once' })
    d1.insert('EventPreparationStep', { id: stepId, family_id: family, preparation_id: planId, chore_id: choreId, position: 1 })
    expect(revision(planId)).toBeGreaterThan(first)
  })

  it('canonical family moves detach associations without transferring the old task or plan', () => {
    const taskMove = fixture()
    d1.run('UPDATE "Chore" SET family_id = ?, assigned_to = ?, created_by = ? WHERE id = ?', foreignFamily, foreignParent, foreignParent, taskMove.choreId)
    expect(steps(taskMove.planId)).toBe(0)
    const eventMove = fixture()
    d1.run('UPDATE "Event" SET family_id = ?, created_by = ? WHERE id = ?', foreignFamily, foreignParent, eventMove.eventId)
    expect(steps(eventMove.planId)).toBe(0)
    expect(d1.count('EventPreparation', 'id = ?', eventMove.planId)).toBe(0)
    expect(d1.count('Chore', 'id = ? AND family_id = ?', eventMove.choreId, family)).toBe(1)
  })

  it('rejects cross-family references and duplicate concrete-task links', () => {
    const first = fixture()
    const second = fixture()
    expect(() => d1.insert('EventPreparationStep', { id: 'prep-d1-dup', family_id: family, preparation_id: second.planId, chore_id: first.choreId, position: 2 })).toThrow()
    expect(() => d1.insert('EventPreparationStep', { id: 'prep-d1-cross', family_id: foreignFamily, preparation_id: first.planId, chore_id: second.choreId, position: 2 })).toThrow()
    expect(d1.count('EventPreparationStep', 'id IN (?, ?)', 'prep-d1-dup', 'prep-d1-cross')).toBe(0)
  })

  it('completion then undo advances preparation continuity without changing the consent material epoch', () => {
    const { choreId } = fixture()
    const read = () => one<{ preparation: number; material: number }>('SELECT preparation_epoch AS preparation, responsibility_epoch AS material FROM "Chore" WHERE id = ?', choreId)
    const initial = read()
    d1.run('UPDATE "Chore" SET status = ?, completed_at = ? WHERE id = ?', 'completed', Date.parse('2026-10-21T14:00:00Z'), choreId)
    d1.run('UPDATE "Chore" SET status = ?, completed_at = NULL WHERE id = ?', 'pending', choreId)
    const current = read()
    expect(current.preparation).toBe(initial.preparation + 2)
    expect(current.material).toBe(initial.material)
  })
})
