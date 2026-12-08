// Take turns (O-39) on D1 (ported from chore-rotation.integration.test.ts):
// create -> hand reassign -> complete -> refill keeps the order, a repeated
// top-up adds nothing, another household's member is refused, and removing a
// member (O-34) drops them from every rotation in the same batch.
import { json, params, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { transitionD1AccountChore } from '@/lib/cloudflare/chore-state'
import { topUpD1HouseholdSeries } from '@/lib/cloudflare/recurring-chores'
import { PATCH } from '@/app/api/chores/route'
import { POST as CREATE } from '@/app/api/chores/create/route'
import { DELETE as REMOVE_MEMBER } from '@/app/api/family/members/[id]/route'

jest.mock('@/lib/notifications-server', () => require('@/__tests__/helpers/two-household').notificationsMock)

const FAM = 'rotint-family'
const FAM2 = 'rotint-family-2'
const SAM = 'rotint-sam'
const ALEX = 'rotint-alex'
const JO = 'rotint-jo'
const OTHER = 'rotint-other'

const DAY = 24 * 60 * 60 * 1000
const now0 = new Date()
const T = new Date(Date.UTC(now0.getUTCFullYear(), now0.getUTCMonth(), now0.getUTCDate()))
const at = (days: number) => new Date(T.getTime() + days * DAY + 12 * 60 * 60 * 1000)
const iso = (d: Date | number) => new Date(d).toISOString().slice(0, 10)

type SeriesRow = { id: string; due_date: number; assigned_to: string | null; rotation_index: number | null; status: string }

describe('take turns on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({
      id: FAM,
      members: [
        { id: SAM, role: 'parent', name: 'Sam' },
        { id: ALEX, role: 'teen', name: 'Alex' },
        { id: JO, role: 'child', name: 'Jo' },
      ],
    })
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: 'parent', name: 'Other' }] })
  })

  const series = (templateId: string) =>
    d1.all<SeriesRow>(
      'SELECT id, due_date, assigned_to, rotation_index, status FROM "Chore" WHERE recurrence_id = ? ORDER BY due_date',
      templateId,
    )
  const who = (templateId: string) => series(templateId).map((c) => c.assigned_to)
  const members = (id: string) =>
    JSON.parse(d1.get<{ r: string }>('SELECT rotation_member_ids AS r FROM "Chore" WHERE id = ?', id)!.r) as string[]

  async function createRotating(title: string, rotation: string[]) {
    const res = await CREATE(
      routeRequest('/api/chores/create', { as: SAM, body: { title, due_date: iso(T), frequency: 'weekly', rotation } }),
    )
    return json(res)
  }
  const patch = (body: unknown, as = SAM) => PATCH(routeRequest('/api/chores', { as, method: 'PATCH', body }))

  it('create -> hand reassign -> complete -> refill -> remove a member', async () => {
    const created = await createRotating('Dishes', [SAM, ALEX, JO])
    expect(created.status).toBe(200)
    const id = created.body.chore.id as string
    expect(who(id)).toEqual([SAM, ALEX, JO, SAM])
    expect(series(id).map((c) => c.rotation_index)).toEqual([0, 1, 2, 0])

    // A parent hands Jo's turn (T+14) to Sam: only that row changes.
    const josTurn = series(id)[2]
    expect((await patch({ choreId: josTurn.id, assigned_to: SAM })).status).toBe(200)
    expect(who(id)).toEqual([SAM, ALEX, SAM, SAM])

    // A week on, Alex ticks their chore (T+7); the household top-up refills
    // in order after the latest place (Sam, place 0) -> Alex, Jo.
    const alexs = series(id)[1]
    const done = await transitionD1AccountChore(
      { userId: ALEX, familyId: FAM, role: 'teen', generation: 0 },
      { kind: 'complete', choreId: alexs.id, key: null, input: { choreId: alexs.id } },
      { now: at(8) },
    )
    expect(done.status).toBe(200)
    await topUpD1HouseholdSeries(FAM, at(8))
    expect(who(id)).toEqual([SAM, ALEX, SAM, SAM, ALEX, JO])
    expect(series(id).map((c) => c.rotation_index)).toEqual([0, 1, 2, 0, 1, 2])

    // Re-running the top-up adds nothing and moves nobody.
    const before = series(id)
    expect(await topUpD1HouseholdSeries(FAM, at(8))).toBe(0)
    expect(series(id)).toEqual(before)

    // A second series that drops to one person when Alex leaves.
    const bins = await createRotating('Bins', [ALEX, JO])
    expect(bins.status).toBe(200)
    const binsId = bins.body.chore.id as string

    // Remove Alex (O-34): in the same batch they leave both rotations.
    const removed = await REMOVE_MEMBER(routeRequest(`/api/family/members/${ALEX}`, { as: SAM, method: 'DELETE' }), params({ id: ALEX }))
    expect(removed.status).toBe(200)
    expect(members(id)).toEqual([SAM, JO])
    expect(members(binsId)).toEqual([JO])
    const afterRemoval = series(id)
    expect(afterRemoval.filter((c) => c.status === 'pending').every((c) => c.assigned_to !== ALEX)).toBe(true)
    expect(afterRemoval[1]).toMatchObject({ assigned_to: ALEX, status: 'completed' })

    // The order carries on without Alex: latest was Jo, so Sam, then Jo.
    await topUpD1HouseholdSeries(FAM, at(15))
    await topUpD1HouseholdSeries(FAM, at(22))
    const dishesNow = series(id)
    expect(dishesNow.slice(6).map((c) => [iso(c.due_date), c.assigned_to])).toEqual([
      [iso(T.getTime() + 42 * DAY), SAM],
      [iso(T.getTime() + 49 * DAY), JO],
    ])
    const binsNow = series(binsId)
    expect(binsNow.slice(4).every((c) => c.assigned_to === JO)).toBe(true)
    expect(binsNow.length).toBeGreaterThan(4)
  })

  it('refuses a member of another household, and writes nothing', async () => {
    const res = await createRotating('Laundry', [SAM, OTHER])
    expect(res.status).toBe(400)
    expect(d1.count('Chore', 'family_id = ? AND title = ?', FAM, 'Laundry')).toBe(0)

    const ok = await createRotating('Laundry', [SAM, JO])
    expect(ok.status).toBe(200)
    const choreId = ok.body.chore.id as string
    expect((await patch({ choreId, rotation: [JO, OTHER] })).status).toBe(400)
    expect(members(choreId)).toEqual([SAM, JO])

    // The other household's parent cannot change it either.
    const foreign = await patch({ choreId, rotation: null }, OTHER)
    expect([403, 404]).toContain(foreign.status)
    expect(members(choreId)).toEqual([SAM, JO])
  })

  it('a chore with no rotation keeps the empty default', () => {
    d1.insert('Chore', { id: 'rotint-plain', family_id: FAM, title: 'Plain', assigned_to: SAM, created_by: SAM, due_date: T })
    const row = d1.get<{ r: string; i: number | null }>('SELECT rotation_member_ids AS r, rotation_index AS i FROM "Chore" WHERE id = ?', 'rotint-plain')
    expect({ r: JSON.parse(row!.r), i: row!.i }).toEqual({ r: [], i: null })
  })
})
