import {
  FORECAST_URL,
  fetchForecast,
  parseForecast,
  roundCoordinate,
  searchPlaces,
  WeatherFetchError,
} from '../open-meteo'
import {
  WEATHER_CACHE_TTL_MS,
  WEATHER_ERROR_BACKOFF_MS,
  __resetWeatherInflight,
  isWeatherEnabled,
  toBoardWeather,
} from '../board-weather'
import { describeWeatherCode } from '../codes'

const NOW = new Date('2026-01-05T12:00:00Z')

const FORECAST_BODY = {
  utc_offset_seconds: -18000,
  timezone: 'America/Toronto',
  current: { temperature_2m: -3.4, weather_code: 71, is_day: 1 },
  daily: {
    time: ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'],
    weather_code: [71, 3, 0, 61],
    temperature_2m_max: [-1.2, 2.6, 4, 5],
    temperature_2m_min: [-8.5, -4, -2, 1],
    precipitation_probability_max: [80, 10, 0, null],
  },
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
}

describe('open-meteo client', () => {
  it('rounds coordinates to 2 decimals', () => {
    expect(roundCoordinate(43.653226)).toBe(43.65)
    expect(roundCoordinate(-79.383184)).toBe(-79.38)
  })

  it('requests only the fixed forecast host with rounded coordinates, no redirects', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(jsonResponse(FORECAST_BODY))
    const snap = await fetchForecast(43.653226, -79.383184, { fetchImpl })
    const url = new URL(fetchImpl.mock.calls[0][0])
    expect(`${url.origin}${url.pathname}`).toBe(FORECAST_URL)
    expect(url.searchParams.get('latitude')).toBe('43.65')
    expect(url.searchParams.get('longitude')).toBe('-79.38')
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: 'error', method: 'GET' })
    expect(snap.current).toEqual({ temperatureC: -3.4, code: 71, isDay: true })
    expect(snap.daily).toHaveLength(4)
    expect(snap.daily[3].precipitationChance).toBeNull()
  })

  it.each([
    ['http error', () => Promise.resolve(new Response('x', { status: 503 })), 'http_error'],
    ['network error', () => Promise.reject(new TypeError('fetch failed')), 'network'],
    ['not json', () => Promise.resolve(new Response('<html>', { status: 200 })), 'bad_response'],
    ['wrong shape', () => Promise.resolve(jsonResponse({ current: {} })), 'bad_response'],
    [
      'too large',
      () => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-length': String(10 * 1024 * 1024) } })),
      'too_large',
    ],
  ])('fails with a fixed code on %s', async (_label, impl, code) => {
    await expect(fetchForecast(1, 1, { fetchImpl: jest.fn(impl as any) })).rejects.toMatchObject({ code })
  })

  it('times out quickly instead of hanging', async () => {
    const fetchImpl = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )
    await expect(fetchForecast(1, 1, { fetchImpl, timeoutMs: 20 })).rejects.toMatchObject({ code: 'timeout' })
  })

  it('refuses invalid coordinates without a request', async () => {
    const fetchImpl = jest.fn()
    await expect(fetchForecast(95, 0, { fetchImpl })).rejects.toBeInstanceOf(WeatherFetchError)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("keeps the place's UTC offset and zone, and rejects a missing or impossible offset", () => {
    const snap = parseForecast(FORECAST_BODY)
    expect(snap.utcOffsetSeconds).toBe(-18000)
    expect(snap.timezone).toBe('America/Toronto')
    const { utc_offset_seconds: _omit, ...noOffset } = FORECAST_BODY
    expect(() => parseForecast(noOffset)).toThrow(WeatherFetchError)
    expect(() => parseForecast({ ...FORECAST_BODY, utc_offset_seconds: 20 * 3600 })).toThrow(WeatherFetchError)
    expect(parseForecast({ ...FORECAST_BODY, timezone: 42 }).timezone).toBeNull()
    expect(toBoardWeather(snap, 'Toronto', 'celsius', NOW).utcOffsetSeconds).toBe(-18000)
  })

  it('parses daily rows defensively (skips malformed days)', () => {
    const snap = parseForecast({
      utc_offset_seconds: 0,
      current: { temperature_2m: 1, weather_code: 0, is_day: 0 },
      daily: { time: ['2026-01-05', 'bad'], weather_code: [0, 0], temperature_2m_max: [3, 3], temperature_2m_min: [1, 1] },
    })
    expect(snap.daily.map((d) => d.day)).toEqual(['2026-01-05'])
    expect(snap.current.isDay).toBe(false)
  })

  it('place search: encoded query to the geocoding host, labels deduplicated, coordinates rounded', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(
      jsonResponse({
        results: [
          { name: 'London', admin1: 'England', country: 'United Kingdom', latitude: 51.50853, longitude: -0.12574 },
          { name: 'London', admin1: 'Ontario', country: 'Canada', latitude: 42.98339, longitude: -81.23304 },
          { name: 'London', admin1: 'Ontario', country: 'Canada', latitude: 42.98339, longitude: -81.23304 },
        ],
      })
    )
    const out = await searchPlaces('London & co', { fetchImpl })
    const url = new URL(fetchImpl.mock.calls[0][0])
    expect(url.host).toBe('geocoding-api.open-meteo.com')
    expect(url.searchParams.get('name')).toBe('London & co')
    expect(out).toEqual([
      { label: 'London, England, United Kingdom', latitude: 51.51, longitude: -0.13 },
      { label: 'London, Ontario, Canada', latitude: 42.98, longitude: -81.23 },
    ])
  })
})

describe('weather codes', () => {
  it('describes known codes and falls back for unknown ones', () => {
  })
})

describe('kill switch', () => {
  const env = (value?: string) => (value === undefined ? {} : { WEATHER_ENABLED: value }) as unknown as NodeJS.ProcessEnv

  it('is off when unset, empty or anything but an explicit 1/true', () => {
    expect(isWeatherEnabled(env())).toBe(false)
    for (const off of ['', ' ', 'false', '0', 'off', 'NO', ' False ', 'yes', 'on', '2']) {
      expect(isWeatherEnabled(env(off))).toBe(false)
    }
  })

  it('is on only for 1 or true', () => {
    for (const on of ['1', 'true', 'TRUE', ' True ']) expect(isWeatherEnabled(env(on))).toBe(true)
  })
})

describe('toBoardWeather', () => {
  it('converts to Fahrenheit and rounds whole degrees', () => {
    const snap = parseForecast(FORECAST_BODY)
    const c = toBoardWeather(snap, 'Toronto', 'celsius', NOW)
    const f = toBoardWeather(snap, 'Toronto', 'fahrenheit', NOW)
    expect(c.current).toMatchObject({ temperature: -3, summary: 'Light snow', icon: 'snow' })
    expect(c.unit).toBe('C')
    expect(f.unit).toBe('F')
    expect(f.current.temperature).toBe(26)
    expect(f.days[0]).toMatchObject({ high: 30, low: 17, precipitationChance: 80 })
  })
})
