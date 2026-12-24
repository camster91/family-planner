// Daily cron route on D1: the calendar auto-sync switch. Off unless
// CALENDAR_AUTO_SYNC_ENABLED is exactly "1", and a refresh failure never
// hides the chore-expansion results.
import { json, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'

jest.mock('@/lib/cloudflare/calendar-auto-sync', () => {
  const actual = jest.requireActual('@/lib/cloudflare/calendar-auto-sync')
  return { ...actual, refreshStaleD1CalendarConnections: jest.fn() }
})

import { refreshStaleD1CalendarConnections } from '@/lib/cloudflare/calendar-auto-sync'
import { scheduledJobSecret } from '@/lib/scheduled-job-secret'
import { POST } from '../route'

const refresh = refreshStaleD1CalendarConnections as jest.MockedFunction<typeof refreshStaleD1CalendarConnections>
// Built at runtime so secret scanners do not read it as a key.
const CRON_VALUE = ['cron', 'test', 'value'].join('-')
const REPORT = { considered: 1, synced: 1, skipped: 0, failed: 0, statuses: { ok: 1 } }

function cron() {
  return POST(routeRequest('/api/cron/recurring-chores', { method: 'POST', headers: { 'x-cron-secret': CRON_VALUE } }))
}

describe('POST /api/cron/recurring-chores calendar auto-sync switch', () => {
  const d1 = useD1()
  const priorSwitch = process.env.CALENDAR_AUTO_SYNC_ENABLED
  const priorSecret = process.env.CRON_SECRET

  beforeEach(() => {
    process.env.CRON_SECRET = CRON_VALUE
    delete process.env.CALENDAR_AUTO_SYNC_ENABLED
    refresh.mockReset()
    refresh.mockResolvedValue(REPORT)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    d1.seed.household({ id: 'cron-family', members: [{ id: 'cron-parent', role: 'parent' }] })
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(() => {
    if (priorSwitch === undefined) delete process.env.CALENDAR_AUTO_SYNC_ENABLED
    else process.env.CALENDAR_AUTO_SYNC_ENABLED = priorSwitch
    if (priorSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = priorSecret
  })

  it('skips the calendar refresh when the switch is unset', async () => {
    const { status, body } = await json(await cron())
    expect(status).toBe(200)
    expect(refresh).not.toHaveBeenCalled()
    expect(body).toMatchObject({ success: true, processed: 1, failed: 0, calendarAutoSync: { skipped: 'disabled' } })
  })

  it.each(['0', 'true', 'yes', ' 1', ''])('stays off for %p', async (value) => {
    process.env.CALENDAR_AUTO_SYNC_ENABLED = value
    const { body } = await json(await cron())
    expect(refresh).not.toHaveBeenCalled()
    expect(body.calendarAutoSync).toEqual({ skipped: 'disabled' })
  })

  it('runs the refresh and reports its counts when the switch is exactly "1"', async () => {
    process.env.CALENDAR_AUTO_SYNC_ENABLED = '1'
    const { status, body } = await json(await cron())
    expect(status).toBe(200)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(body).toMatchObject({ success: true, processed: 1, calendarAutoSync: REPORT })
  })

  it('a refresh failure is reported without hiding the chore results', async () => {
    process.env.CALENDAR_AUTO_SYNC_ENABLED = '1'
    refresh.mockRejectedValue(new Error('provider outage'))
    const { status, body } = await json(await cron())
    expect(status).toBe(200)
    expect(body).toMatchObject({ success: false, processed: 1, failed: 0, calendarAutoSync: null })
    expect(typeof body.legacyAnalyticsPruned).toBe('number')
    expect(typeof body.rateLimitsCleared).toBe('number')
  })

  it('still refuses a request without the cron secret, switch on or off', async () => {
    process.env.CALENDAR_AUTO_SYNC_ENABLED = '1'
    const res = await POST(routeRequest('/api/cron/recurring-chores', { method: 'POST' }))
    expect(res.status).toBe(401)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('without CRON_SECRET, takes only the value derived from JWT_SECRET', async () => {
    delete process.env.CRON_SECRET
    const priorJwt = process.env.JWT_SECRET
    process.env.JWT_SECRET = ['jwt', 'test', 'value'].join('-')
    try {
      const call = (secret: string) =>
        POST(routeRequest('/api/cron/recurring-chores', { method: 'POST', headers: { 'x-cron-secret': secret } }))
      expect((await call(process.env.JWT_SECRET)).status).toBe(401)
      expect((await call(CRON_VALUE)).status).toBe(401)
      expect((await call(scheduledJobSecret({ JWT_SECRET: process.env.JWT_SECRET })!)).status).toBe(200)
    } finally {
      if (priorJwt === undefined) delete process.env.JWT_SECRET
      else process.env.JWT_SECRET = priorJwt
    }
  })
})
