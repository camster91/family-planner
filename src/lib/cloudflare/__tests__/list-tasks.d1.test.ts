// To-do owner and due date on D1 (ported from the PostgreSQL
// list-tasks.integration.test.ts, retire-postgres step 3): the D1 twin
// `setD1ListItemTask` / `readD1ListItemTasks`, scoped to one household,
// parents and teens only, with the 0023 triggers guarding the household.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { LIST_TASKS_READY_ENV } from '@/lib/list-tasks'
import { readD1ListItemTasks, setD1ListItemTask } from '../list-tasks'

const A = 'task-pg-family-a', B = 'task-pg-family-b'
const P = 'task-pg-parent', T = 'task-pg-teen', C = 'task-pg-child', F = 'task-pg-foreign'
const KID = 'task-pg-kid', ARCHIVED = 'task-pg-archived', FKID = 'task-pg-foreign-kid'
const actor = (userId: string, role: string, familyId = A) => ({ familyId, userId, role, generation: 0 })
const parent = actor(P, 'parent'), teen = actor(T, 'teen'), child = actor(C, 'child'), foreign = actor(F, 'parent', B)

describe('to-dos (D1)', () => {
  let d1: SqliteD1
  const set = (who: ReturnType<typeof actor>, input: Parameters<typeof setD1ListItemTask>[1]) => setD1ListItemTask(who, input, d1.db)
  const read = (ids: string[]) => readD1ListItemTasks(A, ids, d1.db)
  const stored = () => d1.all('SELECT item_id, family_id, user_id, member_id, due_day FROM "ListItemTask" ORDER BY item_id')

  beforeEach(() => {
    process.env[LIST_TASKS_READY_ENV] = '1'
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: A, name: 'Task A', invite_code: A, features: { lists: true } },
      { id: B, name: 'Task B', invite_code: B, features: { lists: true } },
    ])
    d1.insert('User', [
      { id: P, email: 'task-pg-parent@example.test', name: 'Parent', role: 'parent', family_id: A, created_at: new Date(1000) },
      { id: T, email: 'task-pg-teen@example.test', name: 'Teen', role: 'teen', family_id: A, created_at: new Date(2000) },
      { id: C, email: 'task-pg-child@example.test', name: 'Child', role: 'child', family_id: A, created_at: new Date(3000) },
      { id: F, email: 'task-pg-foreign@example.test', name: 'PRIVATE FOREIGN NAME', role: 'parent', family_id: B, created_at: new Date(4000) },
    ])
    d1.insert('HouseholdMember', [
      { id: KID, family_id: A, name: 'Kid', role: 'child' },
      { id: ARCHIVED, family_id: A, name: 'Archived', role: 'child', archived_at: new Date(5000) },
      { id: FKID, family_id: B, name: 'PRIVATE FOREIGN KID', role: 'child' },
    ])
    d1.insert('List', [
      { id: 'task-pg-todo', family_id: A, name: 'Jobs', type: 'todo', created_by: P },
      { id: 'task-pg-grocery', family_id: A, name: 'Groceries', type: 'grocery', created_by: P },
      { id: 'task-pg-foreign-list', family_id: B, name: 'PRIVATE B LIST', type: 'todo', created_by: F },
    ])
    d1.insert('ListItem', [
      { id: 'task-pg-i1', list_id: 'task-pg-todo', content: 'Rake leaves', added_by: P },
      { id: 'task-pg-i2', list_id: 'task-pg-todo', content: 'Book dentist', added_by: P },
      { id: 'task-pg-milk', list_id: 'task-pg-grocery', content: 'Milk', added_by: P },
      { id: 'task-pg-fi', list_id: 'task-pg-foreign-list', content: 'PRIVATE B ITEM', added_by: F },
    ])
  })
  afterEach(() => d1.sql.close())
  afterAll(() => { delete process.env[LIST_TASKS_READY_ENV] })

  it('capability off: refuses before any write and reads nothing', async () => {
    d1.insert('ListItemTask', { item_id: 'task-pg-i1', family_id: A, due_day: '2026-01-09' })
    process.env[LIST_TASKS_READY_ENV] = '0'
    expect(await set(parent, { itemId: 'task-pg-i2', due: '2026-01-09' })).toMatchObject({ status: 409, body: { code: 'LIST_TASKS_UNSUPPORTED' } })
    expect((await read(['task-pg-i1'])).size).toBe(0)
    expect(stored()).toHaveLength(1)
  })

  it('sets, changes and clears an owner and a due day; an empty task leaves no row', async () => {
    expect(await set(parent, { itemId: 'task-pg-i1', owner: { kind: 'account', id: T }, due: '2026-01-09' }))
      .toMatchObject({ status: 200, body: { task: { owner: { kind: 'account', id: T, name: 'Teen' }, due: '2026-01-09' } } })
    expect(await set(teen, { itemId: 'task-pg-i1', owner: { kind: 'profile', id: KID } }))
      .toMatchObject({ status: 200, body: { task: { owner: { kind: 'profile', id: KID, name: 'Kid' }, due: '2026-01-09' } } })
    expect(stored()).toEqual([{ item_id: 'task-pg-i1', family_id: A, user_id: null, member_id: KID, due_day: '2026-01-09' }])
    expect(await set(parent, { itemId: 'task-pg-i1', due: null })).toMatchObject({ status: 200, body: { task: { owner: { id: KID }, due: null } } })
    expect(await set(parent, { itemId: 'task-pg-i1', owner: null })).toMatchObject({ status: 200, body: { task: { owner: null, due: null } } })
    expect(stored()).toHaveLength(0)
    await set(parent, { itemId: 'task-pg-i2', due: '2026-02-01' })
    const found = await read(['task-pg-i1', 'task-pg-i2', 'task-pg-fi'])
    expect([...found.entries()]).toEqual([['task-pg-i2', { owner: null, due: '2026-02-01' }]])
  })

  it.each([
    ['a person from another household', { owner: { kind: 'account' as const, id: F } }],
    ['a profile from another household', { owner: { kind: 'profile' as const, id: FKID } }],
    ['an archived profile', { owner: { kind: 'profile' as const, id: ARCHIVED } }],
    ['an unknown person', { owner: { kind: 'account' as const, id: 'nobody' } }],
    ['a date that does not exist', { due: '2026-02-30' }],
  ])('refuses %s and writes nothing', async (_label, change) => {
    expect(await set(parent, { itemId: 'task-pg-i1', ...change })).toMatchObject({ status: 400, body: { code: 'LIST_TASK_INVALID' } })
    expect(stored()).toHaveLength(0)
  })

  it("refuses a child, a grocery item, another household's item and a stale session", async () => {
    expect((await set(child, { itemId: 'task-pg-i1', due: '2026-01-09' })).status).toBe(403)
    expect(await set(parent, { itemId: 'task-pg-milk', due: '2026-01-09' })).toMatchObject({ status: 409, body: { code: 'LIST_TASK_GROCERY' } })
    expect((await set(parent, { itemId: 'task-pg-fi', due: '2026-01-09' })).status).toBe(404)
    expect((await set(foreign, { itemId: 'task-pg-i1', due: '2026-01-09' })).status).toBe(404)
    expect((await set({ ...parent, generation: 5 }, { itemId: 'task-pg-i1', due: '2026-01-09' })).status).toBe(401)
    expect(stored()).toHaveLength(0)
  })

  it('an owner who leaves stops showing; deleting the item or the account removes the row; the database guards the household', async () => {
    await set(parent, { itemId: 'task-pg-i1', owner: { kind: 'account', id: T }, due: '2026-01-09' })
    d1.run('UPDATE "User" SET family_id = NULL WHERE id = ?', T)
    expect((await read(['task-pg-i1'])).get('task-pg-i1')).toEqual({ owner: null, due: '2026-01-09' })
    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', A, T)
    const bad = (row: Record<string, unknown>) => expect(() => d1.insert('ListItemTask', row)).toThrow()
    bad({ item_id: 'task-pg-i2', family_id: A, user_id: F })
    bad({ item_id: 'task-pg-fi', family_id: A, due_day: '2026-01-09' })
    bad({ item_id: 'task-pg-i2', family_id: A, user_id: P, member_id: KID })
    bad({ item_id: 'task-pg-i2', family_id: A })
    expect(() => d1.run('UPDATE "ListItemTask" SET user_id = ? WHERE item_id = ?', F, 'task-pg-i1')).toThrow()
    d1.insert('ListItem', { id: 'task-pg-temp', list_id: 'task-pg-todo', content: 'Temp', added_by: P })
    d1.insert('ListItemTask', { item_id: 'task-pg-temp', family_id: A, due_day: '2026-03-01' })
    d1.run('DELETE FROM "ListItem" WHERE id = ?', 'task-pg-temp')
    expect(stored().map((row) => row.item_id)).toEqual(['task-pg-i1'])
  })
})
