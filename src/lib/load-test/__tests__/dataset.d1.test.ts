import { useD1 } from '@/__tests__/helpers/d1-harness'
import { FEATURES } from '@/lib/features'
import {
  LOAD_FEATURES,
  LOAD_TABLES,
  OWNER_COLUMN,
  PROFILE_COUNTS,
  SERIES_OCCURRENCES,
  SKIPPED,
  SMALL_LIST_ITEMS,
  SMALL_PROJECT_TASKS,
  TEXT_COLUMNS,
  buildLoadDataset,
  deleteSqlStatements,
  profileCounts,
  sqlLiteral,
  toSqlStatements,
  type LoadDatasetOptions,
  type LoadTable,
} from '../dataset'
import type { LoadDataset } from '../types'

const ANCHOR = new Date('2026-12-07T15:00:00.000Z')
// Not a real hash: built at runtime so secret scanners stay quiet.
const PASSWORD_HASH = ['load', 'test', 'not', 'a', 'hash'].join('-')

const small: LoadDatasetOptions = {
  anchor: ANCHOR,
  households: { ordinary: 2, calendar: 1, grocery: 1, history: 1 },
  scale: 0.02,
  passwordHash: PASSWORD_HASH,
}

const rowsOf = (ds: LoadDataset, table: LoadTable) => ds.tables.find((t) => t.table === table)!.rows

/** Map every row to its household id through its owner column. */
function householdOf(ds: LoadDataset): (table: LoadTable, row: Record<string, unknown>) => string | undefined {
  const parents = new Map<string, Map<string, string>>()
  const index = (table: LoadTable) => {
    const map = new Map<string, string>()
    for (const row of rowsOf(ds, table)) map.set(row.id as string, resolve(table, row)!)
    parents.set(table, map)
  }
  const resolve = (table: LoadTable, row: Record<string, unknown>): string | undefined => {
    const owner = row[OWNER_COLUMN[table]] as string
    switch (table) {
      case 'ListItem':
        return parents.get('List')!.get(owner)
      case 'ProjectTask':
        return parents.get('Project')!.get(owner)
      case 'RecipeIngredient':
        return parents.get('Recipe')!.get(owner)
      case 'Notification':
        return parents.get('User')!.get(owner)
      default:
        return owner
    }
  }
  for (const table of ['User', 'List', 'Project', 'Recipe'] as LoadTable[]) index(table)
  return resolve
}

describe('buildLoadDataset', () => {
  const ds = buildLoadDataset(small)

  it('is deterministic', () => {
    expect(buildLoadDataset({ ...small, anchor: new Date(ANCHOR.getTime()) })).toEqual(ds)
    expect(buildLoadDataset({ ...small, seed: 'another.seed' })).not.toEqual(ds)
  })

  it('lists tables in foreign-key order and counts them exactly', () => {
    expect(ds.tables.map((t) => t.table)).toEqual([...LOAD_TABLES])
    for (const { table, rows } of ds.tables) expect(ds.manifest.counts[table]).toBe(rows.length)
    expect(Object.keys(ds.manifest.counts).sort()).toEqual([...LOAD_TABLES].sort())
    expect(ds.manifest).toMatchObject({
      seed: 'herewoven.load.v1',
      anchor: ANCHOR.toISOString(),
      sentinels: 2,
    })
  })

  it('gives every row a unique lt_ id that carries its household ordinal', () => {
    const owner = householdOf(ds)
    const seen = new Set<string>()
    for (const { table, rows } of ds.tables) {
      for (const row of rows) {
        const id = row.id as string
        expect(id).toMatch(/^lt_h\d{3}/)
        expect(seen.has(id)).toBe(false)
        seen.add(id)
        // The id's household part is the household the row belongs to.
        expect(id.startsWith(owner(table as LoadTable, row)!)).toBe(true)
      }
    }
  })

  it('ties every row to a known household', () => {
    const ids = new Set(ds.households.map((h) => h.id))
    const owner = householdOf(ds)
    for (const { table, rows } of ds.tables)
      for (const row of rows) expect(ids.has(owner(table as LoadTable, row)!)).toBe(true)
  })

  it('puts the household marker in every human-readable field, and only that marker', () => {
    const markers = ds.households.map((h) => h.marker)
    expect(new Set(markers).size).toBe(markers.length)
    for (const a of markers) for (const b of markers) if (a !== b) expect(a.includes(b)).toBe(false)
    const markerOf = new Map(ds.households.map((h) => [h.id, h.marker]))
    const owner = householdOf(ds)
    let checked = 0
    for (const { table, rows } of ds.tables) {
      for (const row of rows) {
        const mine = markerOf.get(owner(table as LoadTable, row)!)!
        const text = JSON.stringify(row)
        for (const other of markers) if (other !== mine) expect(text.includes(other)).toBe(false)
        for (const column of TEXT_COLUMNS[table as LoadTable]) {
          const value = row[column]
          if (value === null || value === undefined) continue
          expect(String(value)).toContain(mine)
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(100)
    for (const h of ds.households) for (const a of Object.values(h.accounts)) expect(a.name).toContain(h.marker)
  })

  it('flags sentinels and keeps them ordinary', () => {
    const sentinels = ds.households.filter((h) => h.sentinel)
    expect(sentinels).toHaveLength(2)
    expect(sentinels.every((h) => h.profile === 'ordinary')).toBe(true)
    expect(ds.households.slice(-2)).toEqual(sentinels)
    expect(ds.households.filter((h) => !h.sentinel).map((h) => h.profile)).toEqual([
      'ordinary',
      'ordinary',
      'calendar',
      'grocery',
      'history',
    ])
    expect(buildLoadDataset({ ...small, sentinels: 0 }).households.some((h) => h.sentinel)).toBe(false)
  })

  it('fills every household handle with rows that exist', () => {
    const ids = (table: LoadTable) => new Set(rowsOf(ds, table).map((r) => r.id as string))
    const [lists, chores, stock, recipes, projects, users] = (
      ['List', 'Chore', 'InventoryItem', 'Recipe', 'Project', 'User'] as LoadTable[]
    ).map(ids)
    const groceryLists = new Set(
      rowsOf(ds, 'List')
        .filter((r) => r.type === 'grocery')
        .map((r) => r.id),
    )
    for (const h of ds.households) {
      expect(h.listIds.length).toBeGreaterThan(0)
      expect(h.listIds.every((id) => lists.has(id))).toBe(true)
      expect(groceryLists.has(h.sharedListId)).toBe(true)
      expect(h.choreIds.length).toBeGreaterThan(0)
      expect(h.choreIds.every((id) => chores.has(id))).toBe(true)
      expect(h.inventoryItemIds.length).toBeGreaterThan(0)
      expect(h.inventoryItemIds.every((id) => stock.has(id))).toBe(true)
      expect(h.recipeIds.every((id) => recipes.has(id))).toBe(true)
      expect(h.projectIds.every((id) => projects.has(id))).toBe(true)
      for (const a of Object.values(h.accounts)) {
        expect(users.has(a.id)).toBe(true)
        expect(a.email).toMatch(new RegExp(`^[a-z0-9]+\\.${h.id}@example\\.test$`))
      }
    }
    const roles = rowsOf(ds, 'User').map((u) => u.role)
    expect(roles.filter((r) => r === 'parent')).toHaveLength(2 * ds.households.length)
    expect(rowsOf(ds, 'User').every((u) => u.password === PASSWORD_HASH && u.email_verified === true)).toBe(true)
  })

  it('turns on every feature the app knows', () => {
    expect(Object.keys(LOAD_FEATURES).sort()).toEqual(FEATURES.map((f) => f.key).sort())
    expect(rowsOf(ds, 'Family').every((f) => Object.values(f.features as object).every((v) => v === true))).toBe(true)
  })

  it('has past, today and future dates, equal sort keys and long Unicode text', () => {
    const today = Math.floor(ANCHOR.getTime() / 86_400_000)
    const days = (table: LoadTable, column: string) =>
      rowsOf(ds, table).map((r) => Math.floor((r[column] as Date).getTime() / 86_400_000))
    for (const [table, column] of [
      ['Event', 'start_time'],
      ['Chore', 'due_date'],
      ['InventoryItem', 'expires_on'],
    ] as const) {
      const d = days(table, column)
      expect(d.some((x) => x < today)).toBe(true)
      expect(d.some((x) => x === today)).toBe(true)
      expect(d.some((x) => x > today)).toBe(true)
    }
    const full = buildLoadDataset({
      ...small,
      households: { ordinary: 1, calendar: 0, grocery: 0, history: 0 },
      sentinels: 0,
      scale: 1,
    })
    const positions = rowsOf(full, 'ListItem')
      .filter((r) => r.list_id === full.households[0].sharedListId)
      .map((r) => r.position)
    expect(new Set(positions).size).toBe(positions.length * 0.8)
    const starts = rowsOf(full, 'Event')
      .filter((r) => r.series_id === null)
      .map((r) => (r.start_time as Date).getTime())
    expect(new Set(starts).size).toBe(starts.length * 0.8)
    expect(rowsOf(ds, 'Event').some((r) => /👨‍👩‍👧‍👦/.test(String(r.title)) && String(r.title).length > 300)).toBe(true)
  })

  it('lists what it skips', () => {
    expect(SKIPPED.length).toBeGreaterThan(0)
    expect(SKIPPED.some((s) => /Reward/.test(s.table))).toBe(true)
  })

  it('rejects bad options', () => {
    expect(() => buildLoadDataset({ ...small, scale: 0 })).toThrow(/scale/)
    expect(() => buildLoadDataset({ ...small, scale: 1.5 })).toThrow(/scale/)
    expect(() => buildLoadDataset({ ...small, anchor: new Date('nope') })).toThrow(/anchor/)
    expect(() => buildLoadDataset({ ...small, passwordHash: '' })).toThrow(/passwordHash/)
  })
})

describe('full-scale counts (builder only)', () => {
  it('builds one history household quickly with the capacity-model counts', () => {
    const started = performance.now()
    const ds = buildLoadDataset({
      anchor: ANCHOR,
      households: { ordinary: 0, calendar: 0, grocery: 0, history: 1 },
      sentinels: 0,
      passwordHash: PASSWORD_HASH,
    })
    const elapsed = performance.now() - started
    const c = PROFILE_COUNTS.history
    expect(ds.manifest.counts).toEqual({
      Family: 1,
      User: 4,
      EventSeries: c.recurringRoots,
      Event: c.events + c.recurringRoots * SERIES_OCCURRENCES,
      List: c.lists,
      ListItem: c.itemsInLargestList + (c.lists - 1) * SMALL_LIST_ITEMS,
      Chore: c.choreRoots + c.choreOccurrences,
      Ingredient: c.linesPerRecipe,
      InventoryItem: c.stock,
      InventoryAdjustment: c.adjustments,
      Recipe: c.recipes,
      RecipeIngredient: c.recipes * c.linesPerRecipe,
      Project: c.projects,
      ProjectTask: c.tasksInLargestProject + (c.projects - 1) * SMALL_PROJECT_TASKS,
      PinnedNote: c.notes,
      WishlistItem: c.wishlist,
      Notification: c.notifications,
      AuditLog: c.audit,
    })
    expect(elapsed).toBeLessThan(2000)
  })

  it('scales every count down and keeps each at least 1', () => {
    const tiny = profileCounts('history', 0.0001)
    expect(Object.values(tiny).every((n) => n === 1)).toBe(true)
    expect(profileCounts('grocery', 0.5).itemsInLargestList).toBe(1000)
  })
})

describe('SQL', () => {
  it('escapes literals', () => {
    expect(sqlLiteral(null)).toBe('NULL')
    expect(sqlLiteral(undefined)).toBe('NULL')
    expect(sqlLiteral(true)).toBe('1')
    expect(sqlLiteral(false)).toBe('0')
    expect(sqlLiteral(1.5)).toBe('1.5')
    expect(sqlLiteral(new Date(1234))).toBe('1234')
    expect(sqlLiteral("O'Brien's")).toBe("'O''Brien''s'")
    expect(sqlLiteral({ a: "b'c" })).toBe(`'{"a":"b''c"}'`)
    expect(() => sqlLiteral(Number.NaN)).toThrow()
    expect(() => sqlLiteral('a\u0000b')).toThrow()
  })

  it('splits by rows and by bytes', () => {
    const ds = buildLoadDataset(small)
    const statements = toSqlStatements(ds, { rowsPerStatement: 3 })
    for (const s of statements) expect(s.split('\n').length - 1).toBeLessThanOrEqual(3)
    for (const s of toSqlStatements(ds, { maxStatementBytes: 4000 })) {
      // A single row may exceed the cap on its own; otherwise statements stay under it.
      if (s.split('\n').length > 2) expect(Buffer.byteLength(s)).toBeLessThanOrEqual(4000)
    }
  })

  describe('on the D1 harness (real migrations, foreign keys on)', () => {
    const d1 = useD1()

    it('seeds every row, then deletes only lt_ rows', () => {
      expect(d1.get<{ foreign_keys: number }>('PRAGMA foreign_keys')!.foreign_keys).toBe(1)
      // A row outside the dataset that must survive the delete.
      d1.seed.household({
        id: 'other_family',
        members: [{ id: 'other_parent' }],
      })
      d1.insert('List', {
        id: 'other_list',
        family_id: 'other_family',
        name: 'Not load test',
        created_by: 'other_parent',
      })

      const ds = buildLoadDataset(small)
      for (const statement of toSqlStatements(ds)) d1.sql.exec(statement)
      for (const table of LOAD_TABLES) {
        expect([table, d1.count(table, `id LIKE 'lt\\_%' ESCAPE '\\'`)]).toEqual([table, ds.manifest.counts[table]])
      }
      expect(d1.all('PRAGMA foreign_key_check')).toEqual([])
      // Round trip: text, dates and booleans come back as written.
      const long = rowsOf(ds, 'Event').find((r) => String(r.title).length > 300)!
      expect(d1.get('SELECT title, start_time, is_task FROM "Event" WHERE id = ?', long.id)).toEqual({
        title: long.title,
        start_time: (long.start_time as Date).getTime(),
        is_task: long.is_task ? 1 : 0,
      })

      // A row the app might write for a load-test household during a run.
      d1.insert('PinnedNote', {
        id: 'app_written_note',
        family_id: ds.households[0].id,
        title: 't',
        body: 'b',
        created_by: ds.households[0].accounts.parent1.id,
      })

      for (const statement of deleteSqlStatements()) d1.sql.exec(statement)
      for (const table of LOAD_TABLES)
        expect([table, d1.count(table, `id LIKE 'lt\\_%' ESCAPE '\\'`)]).toEqual([table, 0])
      expect(d1.count('PinnedNote', `id = 'app_written_note'`)).toBe(0)
      expect(d1.count('Family', `id = 'other_family'`)).toBe(1)
      expect(d1.count('User', `id = 'other_parent'`)).toBe(1)
      expect(d1.count('List', `id = 'other_list'`)).toBe(1)

      // Seeding again after a delete works (fresh food generations, same ids).
      for (const statement of toSqlStatements(ds)) d1.sql.exec(statement)
      expect(d1.count('Chore', `id LIKE 'lt\\_%' ESCAPE '\\'`)).toBe(ds.manifest.counts.Chore)
    })
  })
})
