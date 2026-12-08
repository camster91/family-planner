/**
 * Loads the Today board with its display settings and change version (#271).
 *
 * One function for every caller, so the board and its version can never
 * disagree:
 *
 * - the person page (/dashboard/today) and GET /api/device/today load the full
 *   board (`withWeather: true`);
 * - the version routes (GET /api/family/board-version, GET
 *   /api/device/today/version) load it without the forecast and return only
 *   `version`.
 *
 * `version` is a hash of exactly what the board shows (minus `generatedAt` and
 * the forecast itself) plus the display settings and the weather settings. The
 * board re-fetches only when it changes. Hashing the board's own bounded,
 * indexed, `select`-only reads is what makes the check exact: chores have no
 * `updated_at`, and a deleted row leaves no timestamp behind. A forecast that
 * ages out is picked up by the client's slower full refresh instead
 * (src/lib/board-sync.ts), so a weather fetch never changes the version.
 *
 * Audience rules (SHARED_DEVICE.md §9.1): the device audience gets the display
 * settings (idle minutes, night hours) but never photos; the photo ids column
 * is not even read for it.
 */
import { createHash } from 'crypto'
import type { MemberProtocol } from '@/lib/member-subject-contract'
import { type TodayBoardData } from './today-board-data'
import { readD1TodayBoard } from '@/lib/cloudflare/today-board'
import type { D1Store } from '@/lib/cloudflare/database'
export type LoadTodayBoardOptions = {
  familyId: string
  now?: Date
  /** Server-selected member subject protocol; defaults to account protocol 1. */
  memberProtocol?: MemberProtocol
  /** Include the forecast (full board). Version checks leave it out. */
  withWeather?: boolean
} & ({ audience?: 'person'; role: string | null | undefined } | { audience: 'device'; role?: never })

/** Photo types a browser can draw (HEIC is stored for chores but not displayable). */
const DISPLAYABLE_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** Stable, opaque hash of what the board shows. */
export function boardVersion(board: TodayBoardData, weatherKey: unknown): string {
  // generatedAt changes every request; the forecast is refreshed separately.
  const { generatedAt: _generatedAt, weather: _weather, version: _version, ...shown } = board
  void _generatedAt
  void _weather
  void _version
  const hash = createHash('sha256')
    .update(JSON.stringify([shown, weatherKey]))
    .digest('hex')
  return `v1-${hash.slice(0, 24)}`
}

// Weather settings, not the forecast: turning weather on or moving the place
// changes the version; a new forecast does not.
export async function loadTodayBoard(options: LoadTodayBoardOptions, database?: D1Store): Promise<TodayBoardData> {
  const result = await readD1TodayBoard(options, database)
  return { ...result.data, version: boardVersion(result.data, result.weatherKey) }
}
