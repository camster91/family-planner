// Visible sync and the calm display (#271) on D1 (ported from the PostgreSQL
// board-snapshot.integration.test.ts): the Family display columns' defaults and
// the JSON photo ids, and a version that is stable for unchanged data, moves
// for a ticked chore or a deleted grocery row, ignores another household, and
// never reads photos for the device audience. Runs the production
// loadTodayBoard D1 branch (readD1TodayBoard) on the real migrations.
import { useD1 } from '@/__tests__/helpers/d1-harness'
import { loadTodayBoard } from '../board-snapshot'

const FAM = 'bsd1-family'
const FAM2 = 'bsd1-family-2'
const USER = 'bsd1-user'
const USER2 = 'bsd1-user-2'
const NOW = new Date()
const TOMORROW = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + 1))

describe('board snapshot on D1', () => {
  const d1 = useD1()
  type Options = Parameters<typeof loadTodayBoard>[1]
  const load = (options: Options) => loadTodayBoard(d1.db as unknown as Parameters<typeof loadTodayBoard>[0], options)

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    d1.seed.household({ id: FAM, name: 'Bs D1', members: [{ id: USER, role: 'parent', name: 'U' }] })
    d1.seed.household({ id: FAM2, name: 'Bs D1 2', members: [{ id: USER2, role: 'parent', name: 'U2' }] })
    d1.insert('Chore', [
      { id: 'bsd1-chore', family_id: FAM, title: 'Dishes', assigned_to: USER, created_by: USER, due_date: TOMORROW },
      { id: 'bsd1-chore-2', family_id: FAM2, title: 'Dishes 2', assigned_to: USER2, created_by: USER2, due_date: TOMORROW },
    ])
    d1.insert('List', [
      { id: 'bsd1-list', family_id: FAM, name: 'Groceries', type: 'grocery', created_by: USER },
      { id: 'bsd1-empty-list', family_id: FAM, name: 'Empty groceries', type: 'grocery', created_by: USER },
      { id: 'bsd1-shopping-list', family_id: FAM, name: 'Shopping', type: 'shopping', created_by: USER },
      { id: 'bsd1-foreign-list', family_id: FAM2, name: 'Foreign groceries', type: 'grocery', created_by: USER2 },
      { id: 'bsd1-private-list', family_id: FAM, name: 'Private tasks', type: 'todo', created_by: USER },
    ])
    d1.insert('ListItem', { id: 'bsd1-item', list_id: 'bsd1-list', content: 'Milk', added_by: USER })
    d1.insert('Upload', { id: 'bsd1-upload', family_id: FAM, uploaded_by: USER, filename: 'bb5171ab0000aaaa.jpg', content_type: 'image/jpeg', size_bytes: 10 })
  })
  afterEach(() => jest.restoreAllMocks())

  it('device list choices include empty grocery lists and exclude another household and non-grocery lists', async () => {
    const board = await load({ familyId: FAM, audience: 'device', now: NOW })
    expect(board.groceryLists?.map((list) => list.id).sort()).toEqual(['bsd1-empty-list', 'bsd1-list'])
    for (const list of board.groceryLists ?? []) expect(Object.keys(list).sort()).toEqual(['id', 'name'])
    const person = await load({ familyId: FAM, role: 'parent', now: NOW })
    expect(person.groceryLists).toBeUndefined()
  })

  it('defaults: 5 idle minutes, night hours off, no photos', async () => {
    expect(d1.get('SELECT ambient_idle_minutes, night_start, night_end, ambient_photo_ids, board_view FROM "Family" WHERE id = ?', FAM))
      .toEqual({ ambient_idle_minutes: 5, night_start: null, night_end: null, ambient_photo_ids: '[]', board_view: 'cards' })
    const board = await load({ familyId: FAM, role: 'parent', now: NOW })
    expect(board.display).toEqual({ idleMinutes: 5, night: null, view: 'cards', photos: [] })
  })

  it('stores night hours and photo ids; photos reach members only', async () => {
    d1.run('UPDATE "Family" SET night_start = ?, night_end = ?, ambient_photo_ids = ? WHERE id = ?', '21:30', '06:30', JSON.stringify(['bsd1-upload', 'gone']), FAM)
    const person = await load({ familyId: FAM, role: 'child', now: NOW })
    expect(person.display).toEqual({
      idleMinutes: 5,
      night: { start: '21:30', end: '06:30' },
      view: 'cards',
      photos: [{ id: 'bsd1-upload', url: '/api/files/chores/bb5171ab0000aaaa.jpg' }],
    })
    const device = await load({ familyId: FAM, audience: 'device', now: NOW })
    expect(device.display).toEqual({ idleMinutes: 5, night: { start: '21:30', end: '06:30' }, view: 'cards' })
    expect(JSON.stringify(device)).not.toContain('bsd1-upload')
  })

  it('stores the fridge board view and sends it to members and the tablet', async () => {
    d1.run('UPDATE "Family" SET board_view = ? WHERE id = ?', 'people', FAM)
    expect((await load({ familyId: FAM, role: 'parent', now: NOW })).display?.view).toBe('people')
    expect((await load({ familyId: FAM, audience: 'device', now: NOW })).display?.view).toBe('people')
    // The database refuses anything but the two views.
    expect(() => d1.run('UPDATE "Family" SET board_view = ? WHERE id = ?', 'grid', FAM)).toThrow()
  })

  it('the version is stable, moves on a ticked chore or a deleted row, and ignores the other household', async () => {
    const v = (familyId = FAM) => load({ familyId, role: 'parent', now: NOW }).then((b) => b.version)
    const first = await v()
    expect(await v()).toBe(first)

    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', 'completed', 'bsd1-chore-2')
    expect(await v()).toBe(first)

    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', 'completed', 'bsd1-chore')
    const ticked = await v()
    expect(ticked).not.toBe(first)

    d1.run('DELETE FROM "ListItem" WHERE id = ?', 'bsd1-item')
    expect(await v()).not.toBe(ticked)
  })
})
