// Whole-database snapshots for D1 harness tests. Not a test file.
//
//   const before = d1Snapshot(d1)
//   expect((await DELETE(routeRequest('/api/x', { method: 'DELETE' }))).status).toBe(401)
//   expect(d1Snapshot(d1)).toEqual(before)
//
// A denied call must leave every table as it was: not only the table the
// route targets, but also receipts, audit rows and rate-limit counters, and
// no UPDATE may change a column. `rowCounts` is the cheaper per-table count.
import type { Row, SqliteD1 } from './d1-harness'

function tableNames(d1: Pick<SqliteD1, 'all'>): string[] {
  return d1
    .all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
    )
    .map(({ name }) => name)
}

export function rowCounts(d1: Pick<SqliteD1, 'all' | 'count'>): Record<string, number> {
  return Object.fromEntries(tableNames(d1).map((name) => [name, d1.count(name)]))
}

/** Every row of every table (small in-memory fixtures only). */
export function d1Snapshot(d1: Pick<SqliteD1, 'all'>): Record<string, Row[]> {
  return Object.fromEntries(tableNames(d1).map((name) => [name, d1.all(`SELECT * FROM "${name}"`)]))
}
