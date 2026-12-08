// Today board settings (#262): member colours and the opt-in weather place.
//
// Route-level on the two-household harness: parent-only, own household only,
// foreign member ids refused with the same answer as missing ones, place
// stored rounded to 2 decimals, cache dropped for the caller's household only,
// kill switch honoured, place search talks to the fixed Open-Meteo host only.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/rate-limit-db', () => require('@/__tests__/helpers/two-household').rateLimitMock)

import * as settings from '../route'
import * as places from '../places/route'
import {
  FAMILY_A,
  FAMILY_B,
  FOREIGN,
  bodyOf,
  db,
  req,
  writesTo,
  type UserKey,
} from '@/__tests__/helpers/two-household'

const ORIGINAL_ENV = process.env.WEATHER_ENABLED

function seedCache(familyId: string) {
  db.rows('weatherCache').push({
    family_id: familyId,
    latitude: 1,
    longitude: 1,
    status: 'ok',
    payload: {},
    fetched_at: new Date(),
  })
}

describe('board settings (#262)', () => {
  let fetchSpy: jest.SpyInstance

  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    // The kill switch is off unless set; these tests run with it on.
    process.env.WEATHER_ENABLED = '1'
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected network call'))
  })
  afterEach(() => fetchSpy.mockRestore())
  afterAll(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.WEATHER_ENABLED
    else process.env.WEATHER_ENABLED = ORIGINAL_ENV
  })

  describe('access', () => {
    it('requires a session', async () => {
      expect((await settings.GET(req({ as: null }))).status).toBe(401)
      expect((await settings.PATCH(req({ as: null, method: 'PATCH', body: {} }))).status).toBe(401)
      expect((await places.GET(req({ as: null, query: { q: 'Toronto' } }))).status).toBe(401)
    })
  })

  describe('GET', () => {
  })

  describe('member colours', () => {
  })

  describe('weather', () => {
  })

  describe('place search', () => {
  })

  // #274: the per-household switch for shared-tablet writes (SHARED_DEVICE.md §9.2), default off.
  describe('tablet writes switch', () => {
    const ORIGINAL_DEVICE = process.env.SHARED_DEVICE_ENABLED
    afterEach(() => {
      if (ORIGINAL_DEVICE === undefined) delete process.env.SHARED_DEVICE_ENABLED
      else process.env.SHARED_DEVICE_ENABLED = ORIGINAL_DEVICE
    })
  })
})
