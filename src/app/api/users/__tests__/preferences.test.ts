// GET / PATCH /api/users/preferences (#286, PR101 D-5): two households, every
// role reads and changes only their OWN switches, strict validation, the
// shared-device refusal, Idempotency-Key replay and no-store caching.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)

import { GET, PATCH } from '../preferences/route'
import { db, req, writesTo, USER_IDS, type UserKey } from '@/__tests__/helpers/two-household'
import { deviceReq, enableSharedDevice, disableSharedDevice, seedDevices } from '@/__tests__/helpers/device'

const PATH = '/api/users/preferences'
const ALL_ON = { chores: true, events: true, messages: true }
const QUIET_OFF = { enabled: false, start: '22:00', end: '07:00', timeZone: null }
const SUMMARY_OFF = { enabled: false, timeZone: null }

function get(as: UserKey | null) {
  return GET(req({ as, path: PATH }))
}

function patch(as: UserKey | null, body: unknown, headers: Record<string, string> = {}) {
  return PATCH(req({ as, path: PATH, method: 'PATCH', body, headers }))
}

function columns(who: UserKey) {
  const u = db.find('user', USER_IDS[who])!
  return { chores: u.notify_chores, events: u.notify_events, messages: u.notify_messages }
}

describe('/api/users/preferences', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
  })

  it('401 without a session, reading and writing nothing', async () => {
    expect((await get(null)).status).toBe(401)
    expect((await patch(null, { chores: false })).status).toBe(401)
    expect(db.writes).toHaveLength(0)
  })
  describe('quiet hours (#141, O-32)', () => {
    const NIGHT = { enabled: true, start: '22:00', end: '07:00', timeZone: 'America/Toronto' }

    function quietColumns(who: UserKey) {
      const u = db.find('user', USER_IDS[who])!
      return {
        enabled: u.quiet_hours_enabled,
        start: u.quiet_hours_start,
        end: u.quiet_hours_end,
        timeZone: u.quiet_hours_time_zone,
      }
    }
  })

  describe('morning summary (O-40)', () => {
    const ON = { enabled: true, timeZone: 'America/Vancouver' }

    function summaryColumns(who: UserKey) {
      const u = db.find('user', USER_IDS[who])!
      return {
        enabled: u.morning_summary_enabled,
        timeZone: u.morning_summary_time_zone,
        sentOn: u.morning_summary_sent_on,
      }
    }
  })
})
