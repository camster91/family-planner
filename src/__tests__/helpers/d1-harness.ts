// Shared D1 harness for Jest route and repository tests (retire-postgres
// step 3). This file is NOT a test (Jest only collects `*.test.ts`).
//
// It runs the real reviewed migrations in `database/cloudflare/*.sql` on an
// in-memory SQLite database (`node:sqlite`, Node 22.13+) behind an adapter
// that implements the parts of the D1 binding the app uses:
//
//   * prepare(sql).bind(...).first/all/run/raw   (raw feeds @prisma/adapter-d1,
//     so `withD1ReadClient` runs the generated Prisma D1 read client for real)
//   * batch([...])  one BEGIN/COMMIT transaction, rolled back on any error,
//     which is D1's batch guarantee
//   * withSession() the same database (one primary, no replicas)
//
// D1 binding rules are kept strict so a test fails where production would:
// `undefined` and objects such as Date are refused (D1_TYPE_ERROR); booleans
// become 1/0 as D1 stores them.
//
// Usage in a route test:
//
//   import { useD1, signIn, routeRequest } from "@/__tests__/helpers/d1-harness";
//   const d1 = useD1();          // fresh database per test, installed as env.DB
//   beforeEach(() => d1.seed.household(...));
//   const res = await POST(routeRequest("/api/x", { as: "parent-a", body }));
//
// `useD1` sets HEREWOVEN_STORAGE=d1 for the file and makes the Jest
// `@opennextjs/cloudflare` stub return `{ env: { DB } }`, so routes reach the
// database through the production `getD1Database()` path. Sessions are real
// signed JWTs checked against the D1 `User` row (token_version, role, family).
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import type { D1Store, SqlValue } from '@/lib/cloudflare/database'
import { signToken } from '@/lib/auth'

// The installed @types/node predates node:sqlite; type the part used here.
type SqliteParam = string | number | bigint | null | Uint8Array
interface SqliteStatement {
  get(...params: SqliteParam[]): unknown
  all(...params: SqliteParam[]): unknown[]
  run(...params: SqliteParam[]): { changes: number | bigint; lastInsertRowid: number | bigint }
  columns(): Array<{ name: string }>
  setReturnArrays(enabled: boolean): void
}
export interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => SqliteDatabase }

export type Row = Record<string, unknown>

// Every file using the harness: the first D1 read loads the generated read
// client and its wasm query compiler, and migrations run per test; give cold,
// parallel workers room for that.
jest.setTimeout(30_000)

const MIGRATIONS = path.join(process.cwd(), 'database/cloudflare')
// SQLite 3.51 (Node 24's bundled build) refuses a table alias on DELETE inside
// a trigger body, which D1 and Node 22's SQLite accept and 0008 uses. Only on
// such a build, spell the alias out as the table name; the statement means the
// same thing. CI (Node 22, .nvmrc) runs the migration text unchanged.
function triggerDeleteAliasAccepted(): boolean {
  const probe = new DatabaseSync(':memory:')
  try {
    probe.exec('CREATE TABLE t (x); CREATE TABLE u (x); CREATE TRIGGER tr AFTER DELETE ON u BEGIN DELETE FROM t AS r WHERE r.x = OLD.x; END;')
    return true
  } catch {
    return false
  } finally {
    probe.close()
  }
}
function withoutTriggerDeleteAliases(sql: string): string {
  return sql.replace(/DELETE FROM ("[^"]+") AS (\w+) WHERE ([^;]*);/g, (_match, table: string, alias: string, where: string) =>
    `DELETE FROM ${table} WHERE ${where.replace(new RegExp(`\\b${alias}\\.`, 'g'), `${table}.`)};`)
}

let migrationFiles: string[] | null = null
function migrations(): string[] {
  if (migrationFiles) return migrationFiles
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => fs.readFileSync(path.join(MIGRATIONS, name), 'utf8'))
  migrationFiles = triggerDeleteAliasAccepted() ? files : files.map(withoutTriggerDeleteAliases)
  return migrationFiles
}

function bindValue(value: unknown, index: number): SqliteParam {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (value instanceof Uint8Array) return value
  // D1 refuses these too; a test must not pass where the Worker would throw.
  throw new Error(`D1_TYPE_ERROR: Type '${value === undefined ? 'undefined' : Object.prototype.toString.call(value)}' not supported for value at index ${index}`)
}

function d1Error(error: unknown): Error {
  // node:sqlite errors come from another realm, so no `instanceof Error`.
  const message = typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : String(error)
  // D1 surfaces SQLite messages behind this prefix ("D1_ERROR: UNIQUE constraint failed: ...").
  const wrapped = new Error(`D1_ERROR: ${message}`)
  ;(wrapped as Error & { cause?: unknown }).cause = error
  return wrapped
}

const READ_ONLY = /^\s*(SELECT|PRAGMA|EXPLAIN)\b/i

export interface HarnessStatement {
  bind(...values: unknown[]): HarnessStatement
  first<T = Row>(column?: string): Promise<T | null>
  all<T = Row>(): Promise<{ results: T[]; success: true; meta: { changes: number; last_row_id: number } }>
  run(): Promise<{ results: Row[]; success: true; meta: { changes: number; last_row_id: number } }>
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>
  /** Batch execution; not part of the D1 surface. */
  __execute(): { results: Row[]; success: true; meta: { changes: number; last_row_id: number } }
}

export interface SqliteD1 {
  /** The D1 binding (`env.DB`). Also accepted by `withD1ReadClient`. */
  db: D1Store
  /** Direct synchronous access for arranging and asserting rows. */
  sql: SqliteDatabase
  all<T = Row>(query: string, ...params: unknown[]): T[]
  get<T = Row>(query: string, ...params: unknown[]): T | undefined
  run(query: string, ...params: unknown[]): number
  /** Insert one row per object; Date -> Unix ms, boolean -> 1/0, object -> JSON. */
  insert(table: string, rows: Row | Row[]): void
  count(table: string, where?: string, ...params: unknown[]): number
}

/** Storage form for seeded values (the app's D1 convention: Unix-ms dates, JSON text). */
export function storageValue(value: unknown): SqliteParam {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value)
  return value as SqliteParam
}

export function createSqliteD1(): SqliteD1 {
  const sql = new DatabaseSync(':memory:')
  for (const migration of migrations()) sql.exec(migration)
  sql.exec('PRAGMA foreign_keys = ON')

  const changes = () => {
    const row = sql.prepare('SELECT changes() AS changes, last_insert_rowid() AS id').get() as { changes: number; id: number }
    return { changes: Number(row.changes), last_row_id: Number(row.id) }
  }

  const statement = (query: string, values: unknown[] = []): HarnessStatement => {
    const args = () => values.map(bindValue)
    const prepare = () => {
      try {
        return sql.prepare(query)
      } catch (error) {
        throw d1Error(error)
      }
    }
    const execute = () => {
      const stmt = prepare()
      const params = args()
      try {
        if (stmt.columns().length > 0) {
          const results = stmt.all(...params) as Row[]
          return { results, success: true as const, meta: READ_ONLY.test(query) ? { changes: 0, last_row_id: 0 } : changes() }
        }
        stmt.run(...params)
        return { results: [] as Row[], success: true as const, meta: changes() }
      } catch (error) {
        throw d1Error(error)
      }
    }
    const api: HarnessStatement = {
      bind: (...next: unknown[]) => statement(query, next),
      first: async <T,>(column?: string) => {
        const { results } = execute()
        const row = results[0]
        if (!row) return null
        return (column ? (row[column] as T) : (row as T)) ?? null
      },
      all: async <T,>() => {
        const result = execute()
        return result as unknown as { results: T[]; success: true; meta: { changes: number; last_row_id: number } }
      },
      run: async () => execute(),
      raw: async <T,>(options?: { columnNames?: boolean }) => {
        const stmt = prepare()
        const params = args()
        try {
          const columns = stmt.columns().map((column) => column.name)
          if (columns.length === 0) {
            stmt.run(...params)
            return (options?.columnNames ? [[]] : []) as T[]
          }
          // Duplicate column names (joins) need array rows; columns() and
          // setReturnArrays need Node 22.16+ (CI's .nvmrc tracks latest 22).
          stmt.setReturnArrays(true)
          const rows = stmt.all(...params) as unknown[]
          return (options?.columnNames ? [columns, ...rows] : rows) as T[]
        } catch (error) {
          throw d1Error(error)
        }
      },
      __execute: execute,
    }
    return api
  }

  const session = {
    prepare: (query: string) => statement(query),
    batch: async (statements: HarnessStatement[]) => {
      sql.exec('BEGIN')
      try {
        const out = statements.map((s) => s.__execute())
        sql.exec('COMMIT')
        return out
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    },
    exec: async (query: string) => {
      sql.exec(query)
      return { count: 1, duration: 0 }
    },
  }
  const db = { ...session, withSession: () => session } as unknown as D1Store

  const all = <T,>(query: string, ...params: unknown[]) => sql.prepare(query).all(...params.map(storageValue)) as T[]
  const get = <T,>(query: string, ...params: unknown[]) => sql.prepare(query).get(...params.map(storageValue)) as T | undefined
  const run = (query: string, ...params: unknown[]) => Number(sql.prepare(query).run(...params.map(storageValue)).changes)
  const insert = (table: string, rows: Row | Row[]) => {
    for (const row of Array.isArray(rows) ? rows : [rows]) {
      const columns = Object.keys(row)
      const quoted = columns.map((c) => `"${c}"`).join(', ')
      const marks = columns.map(() => '?').join(', ')
      sql.prepare(`INSERT INTO "${table}" (${quoted}) VALUES (${marks})`).run(...columns.map((c) => storageValue(row[c])))
    }
  }
  const count = (table: string, where = '1=1', ...params: unknown[]) =>
    Number((get<{ n: number }>(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`, ...params) ?? { n: 0 }).n)
  return { db, sql, all, get, run, insert, count }
}

// ---------------------------------------------------------------------------
// Request context (`getCloudflareContext().env.DB`)

const ENV_KEY = Symbol.for('herewoven.jest.cloudflareEnv')

/** Install (or clear) the env the Jest `@opennextjs/cloudflare` stub returns. */
export function setCloudflareTestEnv(env: Record<string, unknown> | null): void {
  ;(globalThis as Record<symbol, unknown>)[ENV_KEY] = env ?? undefined
}

export interface D1TestContext extends SqliteD1 {
  seed: Seeder
}

const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i

/**
 * Install `env.DB` with a hook that runs once, right before the next batch
 * reaches the database: a competing change "commits" in the window between a
 * route's reads and its write batch (the window a PostgreSQL row lock used to
 * cover), and the guarded batch must refuse it. With `writesOnly`, read-only
 * batches (e.g. read-witness checks) pass through and the hook waits for a
 * batch that contains an INSERT/UPDATE/DELETE. Call from a test or a
 * beforeEach, after the database is open; set the hook with the returned
 * function (null clears it).
 */
export function beforeNextBatch(
  d1: { db: D1Store },
  options: { writesOnly?: boolean; env?: Record<string, unknown> } = {},
): (hook: (() => void) | null) => void {
  let pending: (() => void) | null = null
  const writes = new WeakSet<object>()
  const tag = (statement: HarnessStatement, write: boolean): HarnessStatement => {
    const wrapped: HarnessStatement = { ...statement, bind: (...values: unknown[]) => tag(statement.bind(...values), write) }
    if (write) writes.add(wrapped)
    return wrapped
  }
  const intercept = (session: D1Store): D1Store => {
    const raw = session as unknown as { prepare(q: string): HarnessStatement; batch(s: HarnessStatement[]): Promise<unknown> }
    return {
      ...session,
      prepare: (q: string) => tag(raw.prepare(q), WRITE_SQL.test(q)),
      batch: async (statements: HarnessStatement[]) => {
        if (pending && (!options.writesOnly || statements.some((s) => writes.has(s)))) {
          const hook = pending
          pending = null
          hook()
        }
        return raw.batch(statements)
      },
    } as unknown as D1Store
  }
  const real = d1.db
  setCloudflareTestEnv({
    ...(options.env ?? {}),
    DB: { ...intercept(real), withSession: () => intercept(real.withSession('first-primary') as unknown as D1Store) },
  })
  return (hook) => {
    pending = hook
  }
}

/**
 * Fresh D1 per test, installed as the request-context binding. Call at
 * describe/file scope. The returned object forwards to the current database.
 */
export function useD1(options: { env?: Record<string, unknown>; perFile?: boolean } = {}): D1TestContext {
  let current: SqliteD1 | null = null
  const priorStorage = process.env.HEREWOVEN_STORAGE
  const open = () => {
    current?.sql.close()
    current = createSqliteD1()
    setCloudflareTestEnv({ ...(options.env ?? {}), DB: current.db })
    activeContext = context
  }
  beforeAll(() => {
    process.env.HEREWOVEN_STORAGE = 'd1'
    if (options.perFile) open()
  })
  if (!options.perFile) beforeEach(open)
  afterAll(() => {
    current?.sql.close()
    current = null
    if (activeContext === context) activeContext = null
    setCloudflareTestEnv(null)
    if (priorStorage === undefined) delete process.env.HEREWOVEN_STORAGE
    else process.env.HEREWOVEN_STORAGE = priorStorage
  })
  const need = () => {
    if (!current) throw new Error('useD1: database is not open (call from a test or hook)')
    return current
  }
  const context = {
    get db() { return need().db },
    get sql() { return need().sql },
    all: (q: string, ...p: unknown[]) => need().all(q, ...p),
    get: (q: string, ...p: unknown[]) => need().get(q, ...p),
    run: (q: string, ...p: unknown[]) => need().run(q, ...p),
    insert: (t: string, r: Row | Row[]) => need().insert(t, r),
    count: (t: string, w?: string, ...p: unknown[]) => need().count(t, w, ...p),
  } as unknown as D1TestContext
  context.seed = seeder(context)
  return context
}

// The useD1 context whose database is open right now. Shared fixture helpers
// with a synchronous, context-free API (helpers/device.ts, the calendar-import
// fixtures) seed through it.
let activeContext: D1TestContext | null = null

/** The open useD1 database; throws when the file did not call useD1(). */
export function activeD1(): D1TestContext {
  if (!activeContext) throw new Error('activeD1: no D1 harness database is open (call useD1() in this test file and seed from a test or hook)')
  return activeContext
}

// ---------------------------------------------------------------------------
// Seeding

export interface MemberSeed {
  id: string
  role?: 'parent' | 'teen' | 'child'
  name?: string
  email?: string
  token_version?: number
  [column: string]: unknown
}

export interface Seeder {
  /** One family and its signed-in members (`User.family_id` is the membership). */
  household(input: { id: string; name?: string; features?: Record<string, boolean> | null; members: MemberSeed[]; [column: string]: unknown }): void
  user(input: MemberSeed & { family_id?: string | null }): void
}

function seeder(d1: Pick<SqliteD1, 'insert'>): Seeder {
  const user = (input: MemberSeed & { family_id?: string | null }) => {
    const { id, role = 'parent', name = id, email = `${id}@example.test`, token_version = 0, ...rest } = input
    d1.insert('User', { id, email, name, role, token_version, password: 'not-a-real-hash', ...rest })
  }
  return {
    user,
    household({ id, name = `Household ${id}`, features = null, members, ...rest }) {
      d1.insert('Family', { id, name, invite_code: `invite-${id}`, features: features ?? {}, ...rest })
      for (const member of members) {
        user({ ...member, family_id: id })
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Requests

/** A real signed session cookie value; the D1 row decides whether it is live. */
export function sessionToken(userId: string, tokenVersion = 0): string {
  return signToken({ userId, email: `${userId}@example.test`, tv: tokenVersion } as Parameters<typeof signToken>[0])
}

export interface RouteRequestOptions {
  /** User id to sign in as; omit for an anonymous request. */
  as?: string | null
  tokenVersion?: number
  method?: string
  body?: unknown
  query?: Record<string, string>
  headers?: Record<string, string>
}

export function routeRequest(pathname: string, options: RouteRequestOptions = {}): NextRequest {
  const url = new URL(pathname, 'http://localhost')
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value)
  const headers = new Headers(options.headers)
  if (options.as) headers.append('cookie', `session_token=${sessionToken(options.as, options.tokenVersion ?? 0)}`)
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  let body: string | undefined
  if (options.body !== undefined) {
    body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  }
  return new NextRequest(url, { method, headers, body })
}

/** Route context for dynamic segments: `params({ id })`. */
export function params<T extends Record<string, string>>(value: T): { params: Promise<T> } {
  return { params: Promise.resolve(value) }
}

export async function json<T = any>(response: Response): Promise<{ status: number; body: T }> {
  const text = await response.text()
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T }
}

export type { SqlValue }

// ---------------------------------------------------------------------------
// Failure injection and whole-database snapshots

/**
 * Install `env.DB` so every statement whose SQL matches `match` fails when it
 * runs (first/all/run/raw, or inside a batch, which then rolls back) with
 * `error()`, as a D1 outage or SQLite error would. Other statements run
 * normally. Call from a test or a beforeEach, after the database is open;
 * `fired()` counts the failures so a test can prove the injection was reached.
 */
export function failStatements(
  d1: { db: D1Store },
  match: RegExp | ((sql: string) => boolean),
  options: { error?: () => Error; env?: Record<string, unknown> } = {},
): { fired(): number } {
  const matches = typeof match === 'function' ? match : (q: string) => match.test(q)
  let fired = 0
  const failure = () => {
    fired += 1
    return options.error?.() ?? new Error('D1_ERROR: injected failure')
  }
  const reject = async (): Promise<never> => {
    throw failure()
  }
  const failing = (statement: HarnessStatement): HarnessStatement => ({
    bind: (...values: unknown[]) => failing(statement.bind(...values)),
    first: reject,
    all: reject,
    run: reject,
    raw: reject,
    __execute: () => {
      throw failure()
    },
  })
  const intercept = (session: D1Store): D1Store => {
    const raw = session as unknown as { prepare(q: string): HarnessStatement }
    return { ...session, prepare: (q: string) => (matches(q) ? failing(raw.prepare(q)) : raw.prepare(q)) } as unknown as D1Store
  }
  const real = d1.db
  setCloudflareTestEnv({
    ...(options.env ?? {}),
    DB: { ...intercept(real), withSession: () => intercept(real.withSession('first-primary') as unknown as D1Store) },
  })
  return { fired: () => fired }
}

/**
 * Every row of every table, for asserting that a refused call changed
 * nothing: `expect(snapshotRows(d1)).toEqual(before)`.
 */
export function snapshotRows(d1: Pick<SqliteD1, 'all'>, options: { except?: string[] } = {}): Record<string, Row[]> {
  const skip = new Set(options.except ?? [])
  const tables = d1
    .all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
    )
    .filter(({ name }) => !skip.has(name))
  const out: Record<string, Row[]> = {}
  // Sorted in JS: some tables are WITHOUT ROWID, so there is no shared ORDER BY.
  const key = (row: Row) => JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? String(v) : v))
  for (const { name } of tables) out[name] = d1.all<Row>(`SELECT * FROM "${name}"`).sort((a, b) => key(a).localeCompare(key(b)))
  return out
}
