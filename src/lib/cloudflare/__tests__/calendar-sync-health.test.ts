// Calendar sync health on D1: the native engine counts failures in a row,
// records the last success and a fixed code, logs one line per failing
// transition; connection reads carry `health`; a reconnect resets the
// streak; and GET /api/ops/calendar-sync-health aggregates without ids.
//
// Runs the real D1 migrations (including 0027_calendar_sync_health.sql) in an
// in-memory SQLite database (node:sqlite) behind a minimal D1Store adapter,
// like family-create-groceries.test.ts.
jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('@/lib/cloudflare/database', () => {
  const actual = jest.requireActual('@/lib/cloudflare/database')
  const holder: { store: unknown } = { store: null }
  return { ...actual, __holder: holder, getD1Database: async () => holder.store }
})

import fs from 'node:fs'
import path from 'node:path'
import type { D1Store } from '@/lib/cloudflare/database'
import { syncD1CalendarConnection } from '@/lib/cloudflare/calendar-two-way-sync'
import {
  commitD1CalendarConnection,
  readD1CalendarConnections,
  type CalendarConnectionActor,
} from '@/lib/cloudflare/calendar-connections'
import { encryptToken, tokenAad } from '@/lib/calendar-sync/token-crypto'
import { ProviderHttpError } from '@/lib/calendar-sync/http'
import { clearSyncEnv, FakeOAuth, FakeProvider, setSyncEnv, TEST_CONFIG } from '@/lib/calendar-sync/__tests__/fakes'
import { GET } from '@/app/api/ops/calendar-sync-health/route'

type SqliteParam = string | number | null
interface SqliteStatement {
  get(...params: SqliteParam[]): unknown
  all(...params: SqliteParam[]): unknown[]
  run(...params: SqliteParam[]): { changes: number | bigint }
}
interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
}
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => SqliteDatabase }
type Row = Record<string, unknown>

// Newer SQLite builds (Node 24's 3.51) reject a table alias on DELETE inside a
// trigger, which D1 and Node 22's SQLite accept. Drop the alias for this
// in-memory copy only; the migration files are unchanged.
const portableSql = (sql: string) =>
  sql.replace(/(DELETE FROM "\w+") AS (\w+) WHERE([^;]*);/g, (_m, head: string, alias: string, cond: string) =>
    `${head} WHERE${cond.replace(new RegExp(`\\b${alias}\\.`, 'g'), '')};`)

function sqliteD1(): { store: D1Store; sql: SqliteDatabase } {
  const sql = new DatabaseSync(':memory:')
  const dir = path.join(process.cwd(), 'database/cloudflare')
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()) {
    sql.exec(portableSql(fs.readFileSync(path.join(dir, file), 'utf8')))
  }
  const statement = (query: string, values: unknown[] = []) => {
    const prepared = () => sql.prepare(query)
    const args = values as SqliteParam[]
    return {
      bind: (...next: unknown[]) => statement(query, next),
      first: async <T,>() => (prepared().get(...args) as T | undefined) ?? null,
      all: async <T,>() => ({ results: prepared().all(...args) as T[], success: true, meta: { changes: 0 } }),
      run: async () => ({ success: true, meta: { changes: Number(prepared().run(...args).changes) } }),
      __exec: () => {
        const stmt = prepared()
        if (/^\s*(SELECT|WITH)/i.test(query) || /\bRETURNING\b/i.test(query)) return { rows: stmt.all(...args), changes: 0 }
        return { rows: [], changes: Number(stmt.run(...args).changes) }
      },
    }
  }
  const session = {
    prepare: (query: string) => statement(query),
    batch: async (statements: Array<ReturnType<typeof statement>>) => {
      sql.exec('BEGIN')
      try {
        const out = statements.map((s) => {
          const r = s.__exec()
          return { results: r.rows as Row[], success: true, meta: { changes: r.changes || (r.rows as Row[]).length } }
        })
        sql.exec('COMMIT')
        return out
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    },
  }
  return { store: { ...session, withSession: () => session } as unknown as D1Store, sql }
}

const NOW = new Date('2026-12-07T12:00:00Z')
const HOUR = 3_600_000
const actorA: CalendarConnectionActor = { userId: 'parent-a', familyId: 'family-a', role: 'parent', generation: 0 }

let d1: ReturnType<typeof sqliteD1>
let provider: FakeProvider
let oauth: FakeOAuth
let warn: jest.SpyInstance
const deps = () => ({ database: d1.store, now: NOW, adapterFor: () => provider, oauthFor: () => oauth, configFor: () => TEST_CONFIG })
const row = (id = 'conn-a') =>
  d1.sql.prepare('SELECT status,failure_count,last_error_code,last_success_at,last_synced_at FROM "CalendarConnection" WHERE id=?').get(id) as Row
const unhealthyLines = () => warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('calendar_sync.unhealthy'))

function seedConnection(id: string, familyId: string, userId: string, extra: Record<string, SqliteParam> = {}) {
  const values: Record<string, SqliteParam> = {
    id, family_id: familyId, user_id: userId, provider: 'google', calendar_id: 'primary', calendar_name: 'Home',
    access_token_enc: encryptToken('ACCESS-OK', tokenAad.access(familyId)),
    refresh_token_enc: encryptToken('REFRESH-OK', tokenAad.refresh(familyId)),
    token_expires_at: NOW.getTime() + HOUR, status: 'ok',
    last_synced_at: NOW.getTime() - HOUR, last_success_at: NOW.getTime() - HOUR,
    created_at: NOW.getTime() - 100 * HOUR, updated_at: NOW.getTime() - HOUR,
    ...extra,
  }
  const keys = Object.keys(values)
  d1.sql.prepare(`INSERT INTO "CalendarConnection" (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => values[k]))
}

beforeAll(() => setSyncEnv())
afterAll(() => clearSyncEnv())
beforeEach(() => {
  d1 = sqliteD1()
  ;(require('@/lib/cloudflare/database').__holder as { store: unknown }).store = d1.store
  for (const f of ['family-a', 'family-b']) d1.sql.prepare('INSERT INTO "Family" (id,name,invite_code) VALUES (?,?,?)').run(f, f, `code-${f}`)
  d1.sql.prepare(`INSERT INTO "User" (id,email,name,family_id,role) VALUES ('parent-a','a@example.test','Alex','family-a','parent')`).run()
  d1.sql.prepare(`INSERT INTO "User" (id,email,name,family_id,role) VALUES ('parent-b','b@example.test','Blair','family-b','parent')`).run()
  seedConnection('conn-a', 'family-a', 'parent-a')
  provider = new FakeProvider()
  oauth = new FakeOAuth()
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('D1 engine: sync health columns', () => {
  it('migration 0027 adds the columns with safe defaults', () => {
    const cols = d1.sql.prepare(`SELECT name,"notnull",dflt_value FROM pragma_table_info('CalendarConnection')`).all() as Row[]
    expect(cols.find((c) => c.name === 'failure_count')).toMatchObject({ notnull: 1, dflt_value: '0' })
    expect(cols.find((c) => c.name === 'last_success_at')).toMatchObject({ notnull: 0 })
    expect(cols.find((c) => c.name === 'last_error_code')).toMatchObject({ notnull: 0 })
  })

  it('counts failures in a row, keeps the last success, and logs once when failing', async () => {
    for (let i = 1; i <= 4; i++) {
      provider.failNext = new ProviderHttpError('network', null)
      await syncD1CalendarConnection(actorA, 'conn-a', deps())
      expect(row()).toMatchObject({ status: 'error', failure_count: i, last_error_code: 'network' })
    }
    expect(row()).toMatchObject({ last_synced_at: NOW.getTime(), last_success_at: NOW.getTime() - HOUR })
    const [dto] = (await readD1CalendarConnections(actorA, d1.store))!
    expect(dto.health).toBe('failing')
    const lines = unhealthyLines()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('"failures":3')
    for (const secret of ['conn-a', 'family-a', 'parent-a', 'Alex', 'example.test']) expect(lines[0]).not.toContain(secret)
  })

  it('a success records last_success_at and ends the streak', async () => {
    d1.sql.prepare(`UPDATE "CalendarConnection" SET status='error',failure_count=5,last_error_code='network'`).run()
    const res = await syncD1CalendarConnection(actorA, 'conn-a', deps())
    expect(res?.status).toBe('ok')
    expect(row()).toMatchObject({ status: 'ok', failure_count: 0, last_error_code: null, last_success_at: NOW.getTime() })
  })

  it('revoked access needs a reconnect at once; a reconnect resets the streak', async () => {
    d1.sql.prepare(`UPDATE "CalendarConnection" SET token_expires_at=?`).run(NOW.getTime() - HOUR)
    oauth.grantRevoked = true
    await syncD1CalendarConnection(actorA, 'conn-a', deps())
    expect(row()).toMatchObject({ status: 'reauth_required', failure_count: 1, last_error_code: 'reauth' })
    const [dto] = (await readD1CalendarConnections(actorA, d1.store))!
    expect(dto).toMatchObject({ health: 'needs_reconnect', is_mine: true })
    expect(unhealthyLines()).toHaveLength(1)

    const out = await commitD1CalendarConnection(actorA, 'google', {
      access_token_enc: encryptToken('ACCESS-NEW', tokenAad.access('family-a')),
      refresh_token_enc: encryptToken('REFRESH-NEW', tokenAad.refresh('family-a')),
      token_expires_at: new Date(NOW.getTime() + HOUR),
    }, d1.store)
    expect(out).toBe('updated')
    expect(row()).toMatchObject({ status: 'pending', failure_count: 0, last_error_code: null, last_success_at: NOW.getTime() - HOUR })
  })
})

describe('GET /api/ops/calendar-sync-health on D1', () => {
  const SAVED = { secret: process.env.CRON_SECRET, storage: process.env.HEREWOVEN_STORAGE }
  beforeEach(() => {
    process.env.CRON_SECRET = 'ops-secret-value'
    process.env.HEREWOVEN_STORAGE = 'd1'
  })
  afterAll(() => {
    for (const [k, v] of [['CRON_SECRET', SAVED.secret], ['HEREWOVEN_STORAGE', SAVED.storage]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  const get = (secret?: string) => GET({
    method: 'GET', url: 'http://localhost/api/ops/calendar-sync-health',
    headers: new Headers(secret ? { 'x-cron-secret': secret } : {}),
  } as any)

  it('refuses without the cron secret', async () => {
    expect((await get()).status).toBe(401)
    expect((await get('wrong')).status).toBe(401)
  })

  it('returns counts across households and nothing identifying', async () => {
    seedConnection('conn-b', 'family-b', 'parent-b', {
      provider: 'microsoft', status: 'reauth_required', failure_count: 1, last_error_code: 'reauth',
      calendar_name: 'Blair private', last_success_at: NOW.getTime() - 3 * HOUR,
    })
    const res = await get('ops-secret-value')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.total).toBe(2)
    expect(body.by_provider.google.status).toEqual({ ok: 1 })
    expect(body.by_provider.microsoft.health.needs_reconnect).toBe(1)
    expect(body.error_codes).toEqual({ reauth: 1 })
    expect(typeof body.oldest_last_success_age_seconds).toBe('number')
    const text = JSON.stringify(body)
    for (const secret of ['conn-a', 'conn-b', 'family-a', 'family-b', 'parent-', 'Alex', 'Blair', 'Home', 'primary', 'example.test', 'ct1.'])
      expect(text).not.toContain(secret)
  })
})

describe('migration 0027 backfill', () => {
  it('fills last success, failures and codes for rows that existed before it', () => {
    const sql = new DatabaseSync(':memory:')
    const dir = path.join(process.cwd(), 'database/cloudflare')
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()
    const health = files.find((f) => f.includes('calendar_sync_health'))!
    for (const file of files.filter((f) => f < health)) sql.exec(portableSql(fs.readFileSync(path.join(dir, file), 'utf8')))
    sql.exec(`INSERT INTO "Family" (id,name,invite_code) VALUES ('f','f','c');
      INSERT INTO "User" (id,email,name,family_id,role) VALUES ('u1','1@x.test','a','f','parent'),('u2','2@x.test','b','f','parent'),('u3','3@x.test','c','f','parent');
      INSERT INTO "CalendarConnection" (id,family_id,user_id,provider,status,last_synced_at,last_error) VALUES
        ('ok','f','u1','google','ok',1000,NULL),
        ('scope','f','u2','google','reauth_required',2000,'Reconnect this calendar and allow access to your calendar events.'),
        ('net','f','u3','google','error',3000,'Could not reach the calendar provider.');`)
    sql.exec(fs.readFileSync(path.join(dir, health), 'utf8'))
    expect(sql.prepare('SELECT id,last_success_at,failure_count,last_error_code FROM "CalendarConnection" ORDER BY id').all()).toEqual([
      { id: 'net', last_success_at: null, failure_count: 1, last_error_code: 'network' },
      { id: 'ok', last_success_at: 1000, failure_count: 0, last_error_code: null },
      { id: 'scope', last_success_at: null, failure_count: 1, last_error_code: 'reauth_scope' },
    ].map((r) => expect.objectContaining(r)))
  })
})
