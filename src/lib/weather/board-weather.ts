import {
  type WeatherSnapshot,
} from './open-meteo'
import { describeWeatherCode, type WeatherIconKind } from './codes'

export const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000
export const WEATHER_ERROR_BACKOFF_MS = 10 * 60 * 1000
/** A cache row stamped further in the future than this is treated as stale (clock jump). */
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000

export type WeatherUnit = 'celsius' | 'fahrenheit'

export function isWeatherUnit(value: unknown): value is WeatherUnit {
  return value === 'celsius' || value === 'fahrenheit'
}

/**
 * Server kill switch. Default OFF: only an explicit `WEATHER_ENABLED=1` or
 * `true` (any case) enables it, so a deployment that never set it sends
 * nothing to Open-Meteo. Households still have to opt in on top.
 */
export function isWeatherEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.WEATHER_ENABLED ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true'
}

/** Board DTO part. Temperatures are whole degrees in `unit`. */
export interface BoardWeather {
  /** The place label a parent chose, e.g. "Toronto, Ontario, Canada". */
  label: string
  unit: 'C' | 'F'
  current: { temperature: number; summary: string; icon: WeatherIconKind; isDay: boolean }
  /** Location-local days from today, soonest first (at most 4). */
  days: Array<{
    day: string
    high: number
    low: number
    summary: string
    icon: WeatherIconKind
    /** Highest chance of precipitation that day, 0–100, when known. */
    precipitationChance: number | null
  }>
  /**
   * The place's UTC offset in seconds. The client picks "today" among `days`
   * by the place's current date (now + offset), not the viewer's zone.
   * Optional for boards built before this field.
   */
  utcOffsetSeconds?: number
  /** When the forecast was fetched from Open-Meteo (server clock, ISO). */
  fetchedAt: string
}

function convert(celsius: number, unit: WeatherUnit): number {
  return Math.round(unit === 'fahrenheit' ? (celsius * 9) / 5 + 32 : celsius)
}

export function toBoardWeather(snapshot: WeatherSnapshot, label: string, unit: WeatherUnit, fetchedAt: Date): BoardWeather {
  const current = describeWeatherCode(snapshot.current.code)
  return {
    label,
    unit: unit === 'fahrenheit' ? 'F' : 'C',
    current: {
      temperature: convert(snapshot.current.temperatureC, unit),
      summary: current.summary,
      icon: current.icon,
      isDay: snapshot.current.isDay,
    },
    days: snapshot.daily.map((d) => {
      const info = describeWeatherCode(d.code)
      return {
        day: d.day,
        high: convert(d.highC, unit),
        low: convert(d.lowC, unit),
        summary: info.summary,
        icon: info.icon,
        precipitationChance: typeof d.precipitationChance === 'number' ? Math.round(d.precipitationChance) : null,
      }
    }),
    utcOffsetSeconds: snapshot.utcOffsetSeconds,
    fetchedAt: fetchedAt.toISOString(),
  }
}

/** One in-flight Open-Meteo request per household and place. */
const inflight = new Map<string, Promise<WeatherSnapshot | null>>()

/** Test hook: forget in-flight requests between tests. */
export function __resetWeatherInflight() {
  inflight.clear()
}
