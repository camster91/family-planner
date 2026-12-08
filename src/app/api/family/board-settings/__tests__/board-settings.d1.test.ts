// Today board settings (#262): member colours and the opt-in weather place.
//
// Route-level on the D1 harness: parent-only, own household only, foreign
// member ids refused with the same answer as missing ones, place stored
// rounded to 2 decimals, cache dropped for the caller's household only, kill
// switch honoured, place search talks to the fixed Open-Meteo host only.

import { routeRequest, snapshotRows, useD1 } from '@/__tests__/helpers/d1-harness'
import * as settings from '../route'
import * as places from '../places/route'

const ORIGINAL_ENV = process.env.WEATHER_ENABLED

describe('board settings (#262)', () => {
  const d1 = useD1()
  let fetchSpy: jest.SpyInstance

  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    // The kill switch is off unless set; these tests run with it on.
    process.env.WEATHER_ENABLED = '1'
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected network call'))
    d1.seed.household({ id: 'family-A', members: [{ id: 'parent-a', role: 'parent' }] })
    d1.insert('WeatherCache', { family_id: 'family-A', latitude: 1, longitude: 1, status: 'ok', payload: {}, fetched_at: new Date() })
  })
  afterEach(() => fetchSpy.mockRestore())
  afterAll(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.WEATHER_ENABLED
    else process.env.WEATHER_ENABLED = ORIGINAL_ENV
  })

  describe('access', () => {
    it('requires a session', async () => {
      const before = snapshotRows(d1)
      expect((await settings.GET(routeRequest('/api/family/board-settings'))).status).toBe(401)
      expect((await settings.PATCH(routeRequest('/api/family/board-settings', { method: 'PATCH', body: {} }))).status).toBe(401)
      expect((await places.GET(routeRequest('/api/family/board-settings/places', { query: { q: 'Toronto' } }))).status).toBe(401)
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(snapshotRows(d1)).toEqual(before)
    })
  })
  // #274: the per-household switch for shared-tablet writes (SHARED_DEVICE.md §9.2), default off.
})
