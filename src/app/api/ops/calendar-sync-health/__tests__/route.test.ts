// GET /api/ops/calendar-sync-health (PostgreSQL backend): protected by the
// existing CRON_SECRET exactly like /api/cron/*, fails closed, and answers
// with counts only. The D1 backend is covered in
// src/lib/cloudflare/__tests__/calendar-sync-health.test.ts.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('@/lib/prisma', () => ({ prisma: { calendarConnection: { findMany: jest.fn() } } }))
jest.mock('@/lib/api-error', () => ({ logRouteError: jest.fn() }))

import { GET } from '../route'
import { prisma } from '@/lib/prisma'
import { logRouteError } from '@/lib/api-error'

const findMany = (prisma as any).calendarConnection.findMany as jest.Mock
const SAVED = { secret: process.env.CRON_SECRET, storage: process.env.HEREWOVEN_STORAGE }
const HOUR = 3_600_000

function get(secret?: string): any {
  return GET({
    method: 'GET',
    url: 'http://localhost/api/ops/calendar-sync-health',
    headers: new Headers(secret === undefined ? {} : { 'x-cron-secret': secret }),
  } as any)
}

beforeEach(() => {
  process.env.CRON_SECRET = 'cron-secret-value'
  delete process.env.HEREWOVEN_STORAGE
  findMany.mockReset()
  ;(logRouteError as jest.Mock).mockReset()
})
afterAll(() => {
  for (const [k, v] of [['CRON_SECRET', SAVED.secret], ['HEREWOVEN_STORAGE', SAVED.storage]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe('GET /api/ops/calendar-sync-health', () => {
  it('500 when CRON_SECRET is unset, reading nothing', async () => {
    delete process.env.CRON_SECRET
    const res = await get('anything')
    expect(res.status).toBe(500)
    expect(findMany).not.toHaveBeenCalled()
  })

  it('401 without the header or with a wrong one, reading nothing', async () => {
    expect((await get()).status).toBe(401)
    expect((await get('cron-secret-valuX')).status).toBe(401)
    expect(findMany).not.toHaveBeenCalled()
  })

  it('selects only health columns and returns aggregate counts with no ids', async () => {
    const now = Date.now()
    findMany.mockResolvedValue([
      { provider: 'google', status: 'ok', calendar_id: 'mia@example.com', failure_count: 0,
        last_success_at: new Date(now - HOUR), last_synced_at: new Date(now - HOUR), created_at: new Date(now - 50 * HOUR), last_error_code: null },
      { provider: 'google', status: 'error', calendar_id: 'primary', failure_count: 5,
        last_success_at: new Date(now - 30 * HOUR), last_synced_at: new Date(now), created_at: new Date(now - 50 * HOUR), last_error_code: 'rate_limited' },
      { provider: 'icloud', status: 'reauth_required', calendar_id: '/calendars/home/', failure_count: 1,
        last_success_at: null, last_synced_at: new Date(now), created_at: new Date(now - 2 * HOUR), last_error_code: 'reauth' },
    ])
    const res = await get('cron-secret-value')
    expect(res.status).toBe(200)
    const select = findMany.mock.calls[0][0].select
    expect(Object.keys(select).sort()).toEqual(
      ['calendar_id', 'created_at', 'failure_count', 'last_error_code', 'last_success_at', 'last_synced_at', 'provider', 'status'],
    )
    expect(findMany.mock.calls[0][0].where).toBeUndefined()
    const body = await res.json()
    expect(body).toMatchObject({
      total: 3,
      by_health: { ok: 1, failing: 1, needs_reconnect: 1, setup: 0, stale: 0 },
      by_provider: {
        google: { total: 2, status: { ok: 1, error: 1 } },
        icloud: { total: 1, status: { reauth_required: 1 } },
      },
      error_codes: { rate_limited: 1, reauth: 1 },
    })
    expect(body.oldest_last_success_age_seconds).toBeGreaterThanOrEqual(30 * 3600)
    const text = JSON.stringify(body)
    for (const s of ['example.com', 'primary', '/calendars/']) expect(text).not.toContain(s)
  })

  it('logs a fixed route label and answers 500 when the read fails', async () => {
    findMany.mockRejectedValue(new Error('db down: SELECT * FROM secret'))
    const res = await get('cron-secret-value')
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
    expect((logRouteError as jest.Mock).mock.calls[0][0]).toBe('GET /api/ops/calendar-sync-health')
  })
})
