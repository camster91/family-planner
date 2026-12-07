// POST /api/cron/recurring-chores: one family that fails to expand must not
// stop the others. Each family is tried, failures are logged and counted.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('@/lib/prisma', () => ({
  prisma: {
    family: { findMany: jest.fn(async () => [{ id: 'fam-a' }, { id: 'fam-b' }, { id: 'fam-c' }]) },
    activity: { deleteMany: jest.fn() },
  },
}))
jest.mock('@/lib/storage-backend', () => ({ storageBackend: jest.fn(() => 'postgres') }))
jest.mock('@/lib/cloudflare/database', () => ({ getD1Database: jest.fn() }))
jest.mock('@/lib/cloudflare/recurring-chores', () => ({ expandAllD1RecurringChores: jest.fn() }))
jest.mock('@/lib/cloudflare/legacy-analytics', () => ({ pruneAllD1LegacyAnalytics: jest.fn() }))
jest.mock('@/lib/rate-limit-db', () => ({ cleanupRateLimits: jest.fn() }))
jest.mock('@/lib/recurringChores', () => ({ expandAllRecurringChores: jest.fn() }))
jest.mock('@/lib/api-error', () => ({ logRouteError: jest.fn() }))

import { POST } from '../route'
import { expandAllRecurringChores } from '@/lib/recurringChores'
import { logRouteError } from '@/lib/api-error'
import { prisma } from '@/lib/prisma'
import { storageBackend } from '@/lib/storage-backend'
import { getD1Database } from '@/lib/cloudflare/database'
import { expandAllD1RecurringChores } from '@/lib/cloudflare/recurring-chores'
import { pruneAllD1LegacyAnalytics } from '@/lib/cloudflare/legacy-analytics'
import { LEGACY_ANALYTICS_RETENTION_MS } from '@/lib/legacy-analytics'
import { cleanupRateLimits } from '@/lib/rate-limit-db'

const expand = expandAllRecurringChores as jest.Mock
const logError = logRouteError as jest.Mock
const deleteMany = (prisma as any).activity.deleteMany as jest.Mock
const backend = storageBackend as jest.Mock
const d1Prune = pruneAllD1LegacyAnalytics as jest.Mock
const d1Expand = expandAllD1RecurringChores as jest.Mock
const d1Database = getD1Database as jest.Mock
const cleanup = cleanupRateLimits as jest.Mock
const SAVED = process.env.CRON_SECRET

function post(secret = 'cron-secret-value'): any {
  return POST({
    method: 'POST',
    url: 'http://localhost/api/cron/recurring-chores',
    headers: new Headers({ 'x-cron-secret': secret }),
  } as any)
}

beforeEach(() => {
  process.env.CRON_SECRET = 'cron-secret-value'
  expand.mockReset()
  logError.mockReset()
  deleteMany.mockReset()
  deleteMany.mockResolvedValue({ count: 0 })
  backend.mockReturnValue('postgres')
  d1Prune.mockReset()
  d1Expand.mockReset()
  d1Database.mockReset()
  cleanup.mockReset()
  cleanup.mockResolvedValue(0)
})

afterAll(() => {
  if (SAVED === undefined) delete process.env.CRON_SECRET
  else process.env.CRON_SECRET = SAVED
})

describe('POST /api/cron/recurring-chores', () => {
  it('keeps going after one family fails and reports the counts', async () => {
    expand.mockImplementation(async (familyId: string) => {
      if (familyId === 'fam-b') throw new Error('database hiccup')
      return familyId === 'fam-a' ? 3 : 0
    })
    const res = await post()
    expect(res.status).toBe(200)
    expect(expand.mock.calls.map((c) => c[0])).toEqual(['fam-a', 'fam-b', 'fam-c'])
    const body = await res.json()
    expect(body).toEqual({
      success: false,
      legacyAnalyticsPruned: 0,
      rateLimitsCleared: 0,
      processed: 2,
      failed: 1,
      families: 1,
      details: [{ familyId: 'fam-a', inserted: 3 }],
    })
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError.mock.calls[0][1]).toBeInstanceOf(Error)
  })

  it('reports success when every family expands', async () => {
    expand.mockResolvedValue(0)
    const body = await (await post()).json()
    expect(body).toMatchObject({ success: true, processed: 3, failed: 0 })
    expect(logError).not.toHaveBeenCalled()
  })

  it('still rejects a wrong secret without expanding or deleting anything', async () => {
    const res = await post('wrong-secret-value')
    expect(res.status).toBe(401)
    expect(expand).not.toHaveBeenCalled()
    expect(deleteMany).not.toHaveBeenCalled()
    expect(cleanup).not.toHaveBeenCalled()
  })
})

describe('POST /api/cron/recurring-chores: expired rate-limit counters', () => {
  it('deletes expired counters (their keys hold IP and email addresses)', async () => {
    expand.mockResolvedValue(0)
    cleanup.mockResolvedValue(5)
    const body = await (await post()).json()
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(body).toMatchObject({ success: true, rateLimitsCleared: 5 })
  })

  it('logs a cleanup failure and reports it', async () => {
    expand.mockResolvedValue(0)
    cleanup.mockRejectedValue(new Error('database hiccup'))
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: false, rateLimitsCleared: null, legacyAnalyticsPruned: 0 })
    expect(logError.mock.calls[0][0]).toContain('rate-limit cleanup')
  })
})

describe('POST /api/cron/recurring-chores: legacy page-visit retention', () => {
  it('deletes legacy rows in every household older than 90 days (PostgreSQL)', async () => {
    expand.mockResolvedValue(0)
    deleteMany.mockResolvedValue({ count: 4 })
    const before = Date.now()
    const body = await (await post()).json()
    expect(body).toMatchObject({ success: true, legacyAnalyticsPruned: 4 })
    expect(deleteMany).toHaveBeenCalledTimes(1)
    const where = deleteMany.mock.calls[0][0].where
    // Not scoped to one household: every household's old rows go.
    expect(where.family_id).toBeUndefined()
    expect(where.type).toEqual({ startsWith: 'event\\_', notIn: ['event_created'] })
    const cutoff = (where.created_at.lt as Date).getTime()
    expect(cutoff).toBeGreaterThanOrEqual(before - LEGACY_ANALYTICS_RETENTION_MS)
    expect(cutoff).toBeLessThanOrEqual(Date.now() - LEGACY_ANALYTICS_RETENTION_MS)
  })

  it('uses the D1 statement on Cloudflare', async () => {
    backend.mockReturnValue('d1')
    const database = {
      prepare: jest.fn(() => ({ all: async () => ({ results: [{ id: 'fam-a' }] }) })),
    }
    d1Database.mockResolvedValue(database)
    d1Expand.mockResolvedValue(0)
    d1Prune.mockResolvedValue(2)
    const body = await (await post()).json()
    expect(body).toMatchObject({ success: true, processed: 1, legacyAnalyticsPruned: 2 })
    expect(d1Prune).toHaveBeenCalledWith(database)
    expect(deleteMany).not.toHaveBeenCalled()
  })

  it('logs a retention failure without hiding the chore results', async () => {
    expand.mockResolvedValue(1)
    deleteMany.mockRejectedValue(new Error('database hiccup'))
    const res = await post()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ success: false, processed: 3, failed: 0, legacyAnalyticsPruned: null })
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError.mock.calls[0][0]).toContain('legacy analytics retention')
  })
})
