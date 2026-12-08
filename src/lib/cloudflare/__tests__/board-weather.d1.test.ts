// Board weather cache (#262) on D1 (ported from the PostgreSQL
// src/lib/weather/__tests__/board-weather.integration.test.ts): the
// WeatherCache upsert (including the NULL payload of a failed fetch),
// per-household rows, the family-delete cascade and the board-settings
// columns' defaults. No network: only the global fetch is stubbed.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { WEATHER_ERROR_BACKOFF_MS } from '@/lib/weather/board-weather'
import { getD1BoardWeather } from '../today-board-weather'

const FORECAST = {
  utc_offset_seconds: -14400,
  timezone: 'America/Toronto',
  current: { temperature_2m: 21.4, weather_code: 2, is_day: 1 },
  daily: {
    time: ['2026-06-01', '2026-06-02'],
    weather_code: [2, 61],
    temperature_2m_max: [24, 19],
    temperature_2m_min: [12, 11],
    precipitation_probability_max: [5, 70],
  },
}
const FAM = 'wxd1-family'
const FAM2 = 'wxd1-family-2'
const USER = 'wxd1-user'
const NOW = new Date('2026-06-01T12:00:00Z')
type Family = { weather_enabled: number; weather_latitude: number | null; weather_longitude: number | null; weather_label: string | null; weather_unit: string | null }

describe('board weather on D1', () => {
  let d1: SqliteD1
  let fetchSpy: jest.SpyInstance
  const priorEnabled = process.env.WEATHER_ENABLED
  // The production caller (today-board) reads the config from the Family row.
  const config = (familyId: string) => {
    const f = d1.get<Family>('SELECT weather_enabled, weather_latitude, weather_longitude, weather_label, weather_unit FROM "Family" WHERE id = ?', familyId)!
    return { enabled: f.weather_enabled === 1, latitude: Number(f.weather_latitude), longitude: Number(f.weather_longitude), label: f.weather_label, unit: f.weather_unit }
  }
  const weather = (familyId: string, now: Date) => getD1BoardWeather(familyId, now, config(familyId), d1.db)
  const ok = () => new Response(JSON.stringify(FORECAST), { status: 200 })
  const down = () => new Response('down', { status: 503 })

  beforeEach(() => {
    process.env.WEATHER_ENABLED = '1'
    fetchSpy = jest.spyOn(globalThis, 'fetch')
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: FAM, name: 'Wx D1', invite_code: 'wxd1-invite' },
      { id: FAM2, name: 'Wx D1 2', invite_code: 'wxd1-invite-2' },
    ])
    d1.insert('User', { id: USER, email: 'u@wxd1.test', name: 'U', role: 'parent', family_id: FAM })
  })
  afterEach(() => {
    fetchSpy.mockRestore()
    d1.sql.close()
  })
  afterAll(() => {
    if (priorEnabled === undefined) delete process.env.WEATHER_ENABLED
    else process.env.WEATHER_ENABLED = priorEnabled
  })

  it('defaults: weather off, Celsius, no place, no member colour', async () => {
    expect(d1.get('SELECT weather_enabled, weather_unit, weather_latitude, weather_label FROM "Family" WHERE id = ?', FAM))
      .toEqual({ weather_enabled: 0, weather_unit: 'celsius', weather_latitude: null, weather_label: null })
    expect(d1.get('SELECT board_color FROM "User" WHERE id = ?', USER)).toEqual({ board_color: null })
    expect(await weather(FAM, NOW)).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('stores ok and error rows per household, serves the cache, and backs off after a failure', async () => {
    d1.run('UPDATE "Family" SET weather_enabled = 1, weather_latitude = 43.65, weather_longitude = -79.38, weather_label = ? WHERE id = ?', 'Toronto', FAM)
    d1.run('UPDATE "Family" SET weather_enabled = 1, weather_latitude = 51.51, weather_longitude = -0.13, weather_label = ? WHERE id = ?', 'London', FAM2)

    fetchSpy.mockImplementation(async () => ok())
    const first = await weather(FAM, NOW)
    expect(first).toMatchObject({ label: 'Toronto', current: { temperature: 21, summary: 'Partly cloudy' } })
    const row = d1.get<{ status: string; latitude: number; longitude: number; payload: string }>('SELECT status, latitude, longitude, payload FROM "WeatherCache" WHERE family_id = ?', FAM)!
    expect(row).toMatchObject({ status: 'ok', latitude: 43.65, longitude: -79.38 })
    const payload = JSON.parse(row.payload)
    expect(payload.current.temperatureC).toBe(21.4)
    // The place's offset is cached so "today" is chosen by the place's date.
    expect(payload.utcOffsetSeconds).toBe(-14400)
    expect(first?.utcOffsetSeconds).toBe(-14400)

    // Served from the row; no request.
    const cached = await weather(FAM, new Date(NOW.getTime() + 60_000))
    expect(cached?.fetchedAt).toBe(NOW.toISOString())
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Household 2 fails: an 'error' row with a NULL payload, and household 1 is untouched.
    fetchSpy.mockReset()
    fetchSpy.mockImplementation(async () => down())
    expect(await weather(FAM2, NOW)).toBeNull()
    expect(d1.get('SELECT status, payload FROM "WeatherCache" WHERE family_id = ?', FAM2)).toEqual({ status: 'error', payload: null })
    expect(await weather(FAM2, new Date(NOW.getTime() + 60_000))).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(d1.get('SELECT status FROM "WeatherCache" WHERE family_id = ?', FAM)).toEqual({ status: 'ok' })

    // Recovery replaces the error row in place (upsert on the family key).
    fetchSpy.mockImplementation(async () => ok())
    const later = new Date(NOW.getTime() + WEATHER_ERROR_BACKOFF_MS + 1000)
    expect(await weather(FAM2, later)).toMatchObject({ label: 'London' })
    expect(d1.count('WeatherCache', 'family_id = ?', FAM2)).toBe(1)
  })

  it('deleting a household deletes its cache row', () => {
    const temp = 'wxd1-family-temp'
    d1.insert('Family', { id: temp, name: 'Temp', invite_code: 'wxd1-invite-temp' })
    d1.insert('WeatherCache', { family_id: temp, latitude: 1, longitude: 1, status: 'ok', payload: {}, fetched_at: NOW })
    d1.run('DELETE FROM "Family" WHERE id = ?', temp)
    expect(d1.count('WeatherCache', 'family_id = ?', temp)).toBe(0)
  })
})
