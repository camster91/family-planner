/**
 * Shared-device credentials (#157 contract, #240): tokens, per-request
 * resolution, refresh rotation with reuse detection, elevation and cookies.
 * Contract: docs/architecture/SHARED_DEVICE.md §4, §6, §8; ADR-0006.
 *
 * A device is never a person. Nothing here produces a `TokenPayload` or reads
 * `session_token`; the shared refusal layer checks device cookies before
 * person authentication, while this module remains the source of truth for
 * device identity. The actor types below are the only identities a device
 * request can resolve to.
 *
 * Every token is 256 random bits behind a versioned `fpd1_` prefix and is
 * stored only as `sha256` hex (`hashToken`). Plaintext exists only in the
 * Set-Cookie header or JSON body that hands it to the tablet.
 */
import crypto from 'crypto'
import { hashToken } from '@/lib/tokens'
import { timingSafeEqualStr } from '@/lib/constant-time'
import { writeDeviceAudit, type ElevationEndReason } from '@/lib/device-audit'
// ---------------------------------------------------------------------------
// Constants (§4, §6.3; O-2 and O-8 confirmed/defaulted)

// Preserve existing imports while keeping cookie-only middleware free of DB code.
export {
  DEVICE_ACCESS_COOKIE, DEVICE_REFRESH_COOKIE, DEVICE_ELEVATION_HEADER,
  PERSON_SESSION_COOKIE, ACCESS_TTL_MS, REFRESH_TTL_MS,
  setDeviceCookies, clearDeviceCookies, clearPersonSessionCookie,
} from '@/lib/device-cookies'
import {
  DEVICE_ACCESS_COOKIE, DEVICE_REFRESH_COOKIE, ACCESS_TTL_MS, REFRESH_TTL_MS,
} from '@/lib/device-cookies'

/** Rule 3: a rotated refresh token replayed this soon, with an unused successor, is a lost response. */
export const REFRESH_REUSE_GRACE_MS = 60 * 1000
/** Rotated generations older than this are deleted on the device's next refresh (§3 notes). */
export const ROTATED_SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000
export const ELEVATION_IDLE_MS = 5 * 60 * 1000
export const ELEVATION_MAX_MS = 15 * 60 * 1000

// ---------------------------------------------------------------------------
// Tokens

export type DeviceTokenKind = 'a' | 'r' | 'e' | 'p'

/** `fpd1_<kind>_` + base64url(32 random bytes). a=access, r=refresh, e=elevation, p=pairing claim. */
export function generateDeviceToken(kind: DeviceTokenKind): string {
  return `fpd1_${kind}_${crypto.randomBytes(32).toString('base64url')}`
}

export { hashToken as hashDeviceToken }

// ---------------------------------------------------------------------------
// Actors

interface DeviceIdentity {
  deviceId: string
  familyId: string
  sessionId: string
  label: string
}

/** The shared surface itself, no person. */
export interface DeviceActor extends DeviceIdentity {
  kind: 'device'
}

/** A parent who proved identity on this tablet (§6). Never a person session. */
export interface ElevatedParentActor extends DeviceIdentity {
  kind: 'device_elevated_parent'
  parentId: string
  parentName: string
}

export type SharedDeviceActor = DeviceActor | ElevatedParentActor

// ---------------------------------------------------------------------------
// Database shapes
export const DEVICE_ROW_SELECT = {
  id: true,
  family_id: true,
  label: true,
  revoked_at: true,
  last_seen_at: true,
  elevation_token_hash: true,
  elevated_user_id: true,
  elevated_token_version: true,
  elevation_method: true,
  elevation_started_at: true,
  elevation_last_used_at: true,
  elevation_expires_at: true,
} as const

export interface DeviceRow {
  id: string
  family_id: string
  label: string
  revoked_at: Date | null
  last_seen_at: Date | null
  elevation_token_hash: string | null
  elevated_user_id: string | null
  elevated_token_version: number | null
  elevation_method: string | null
  elevation_started_at: Date | null
  elevation_last_used_at: Date | null
  elevation_expires_at: Date | null
}

export const CLEARED_ELEVATION = {
  elevation_token_hash: null,
  elevated_user_id: null,
  elevated_token_version: null,
  elevation_method: null,
  elevation_started_at: null,
  elevation_last_used_at: null,
  elevation_expires_at: null,
} as const

// ---------------------------------------------------------------------------
// Session issue

export interface IssuedDeviceTokens {
  sessionId: string
  accessToken: string
  refreshToken: string
  accessExpiresAt: Date
  refreshExpiresAt: Date
}

// ---------------------------------------------------------------------------
// Per-request resolution (§4)

export type DeviceAuthErrorCode = 'DEVICE_ACCESS_EXPIRED' | 'DEVICE_REVOKED' | 'DEVICE_SESSION_INVALID' | 'SERVICE_UNAVAILABLE'

export type DeviceAuthResult =
  | { ok: true; actor: DeviceActor; device: DeviceRow }
  | { ok: false; status: 401 | 503; code: DeviceAuthErrorCode }

export interface DeviceCookieValues {
  access?: string
  refresh?: string
}

type CookieSource = { cookies: { get: (name: string) => { value: string } | undefined } }

export function readDeviceCookies(request: CookieSource): DeviceCookieValues {
  return {
    access: request.cookies.get(DEVICE_ACCESS_COOKIE)?.value || undefined,
    refresh: request.cookies.get(DEVICE_REFRESH_COOKIE)?.value || undefined,
  }
}

/**
 * Resolve the device access cookie. One indexed lookup, then two throttled
 * writes (`first_used_at` once per generation, which the refresh grace rule
 * depends on, and `last_seen_at` at most every 5 minutes).
 *
 * Fails closed on a database error with 503 (not a terminal code), so a
 * database blip denies access without making the tablet purge itself.
 */
export async function resolveDeviceAccess(cookies: DeviceCookieValues, now: Date): Promise<DeviceAuthResult> {
  const { resolveD1DeviceAccess } = await import('@/lib/cloudflare/device-sessions')
  return resolveD1DeviceAccess(cookies, now)
  // No access cookie but a refresh cookie: the 1-hour cookie expired in the
  // browser; tell the client to refresh rather than purge.
}

// ---------------------------------------------------------------------------
// Refresh rotation with reuse detection (§4 rules 1–4)

export type RefreshResult =
  | { ok: true; tokens: IssuedDeviceTokens; deviceId: string; familyId: string; path: 'rotated' | 'grace_reissued' }
  | { ok: false; code: 'DEVICE_REVOKED' | 'DEVICE_SESSION_INVALID'; deviceId?: string; reuseDetected?: boolean }

/** Look up a refresh cookie's row without changing anything (used for rate-limit keys). */
export async function findRefreshDeviceId(refreshToken: string): Promise<string | null> {
  const { findD1RefreshDeviceId } = await import('@/lib/cloudflare/device-sessions')
  return findD1RefreshDeviceId(refreshToken)
}

export async function refreshDeviceSession(refreshToken: string, now: Date): Promise<RefreshResult> {
  const { refreshD1DeviceSession } = await import('@/lib/cloudflare/device-sessions')
  return refreshD1DeviceSession(refreshToken, now)
}

/**
 * Login guard (§4 "Coexistence", O-13): does this request carry a device
 * credential that still works? A valid access cookie, or a refresh cookie
 * whose session is live (looked up, never rotated here).
 */
export async function hasLiveDeviceCredential(cookies: DeviceCookieValues, now: Date): Promise<boolean> {
  const { getD1Database } = await import('@/lib/cloudflare/database')
  const { hasD1DeviceCredential } = await import('@/lib/cloudflare/device-credentials')
  return hasD1DeviceCredential(await getD1Database(), {
    access: cookies.access ? hashToken(cookies.access) : undefined,
    refresh: cookies.refresh ? hashToken(cookies.refresh) : undefined,
  }, now.getTime(), REFRESH_REUSE_GRACE_MS)
}

// ---------------------------------------------------------------------------
// Revocation (§8)
// ---------------------------------------------------------------------------
// Elevation (§6)

export interface ElevationState {
  active: boolean
  memberId: string | null
  expiresAt: string | null
}

type ElevationClock = Pick<DeviceRow, 'elevation_token_hash' | 'elevation_expires_at' | 'elevation_last_used_at'>

/** Why an elevation is no longer usable at `now`, or null while it is. */
export function elevationEndReason(device: ElevationClock, now: Date): 'idle' | 'max' | null {
  if (!device.elevation_expires_at || now.getTime() >= device.elevation_expires_at.getTime()) return 'max'
  if (!device.elevation_last_used_at || now.getTime() - device.elevation_last_used_at.getTime() >= ELEVATION_IDLE_MS) {
    return 'idle'
  }
  return null
}

/** What `/api/device/me` reports; never the token. */
export function elevationState(device: DeviceRow, now: Date): ElevationState {
  const active = Boolean(device.elevation_token_hash) && elevationEndReason(device, now) === null
  return {
    active,
    memberId: active ? device.elevated_user_id : null,
    expiresAt: active && device.elevation_expires_at ? device.elevation_expires_at.toISOString() : null,
  }
}

/** Clear the elevation columns, only if they still hold `expectedHash` (a newer elevation is left alone). */
export async function clearElevation(deviceId: string, expectedHash: string): Promise<boolean> {
  const { clearD1Elevation } = await import('@/lib/cloudflare/device-sessions')
  return clearD1Elevation(deviceId, expectedHash)
}

export async function endElevation(
  device: DeviceRow,
  reason: ElevationEndReason
): Promise<void> {
  if (!device.elevation_token_hash) return
  const cleared = await clearElevation(device.id, device.elevation_token_hash)
  if (cleared) {
    await writeDeviceAudit({
      familyId: device.family_id,
      deviceId: device.id,
      actorUserId: device.elevated_user_id,
      type: 'device.elevation_ended',
      metadata: { reason },
    })
  }
}

/** Does the presented header match this device's live elevation hash? (Bound to the device.) */
export function elevationHeaderMatches(device: DeviceRow, header: string | null | undefined): boolean {
  if (!header || !device.elevation_token_hash) return false
  return timingSafeEqualStr(hashToken(header), device.elevation_token_hash)
}

export type ElevationResult =
  | { ok: true; actor: ElevatedParentActor }
  | { ok: false; status: 403; code: 'ELEVATION_REQUIRED' | 'ELEVATION_EXPIRED' }

/**
 * Check `X-Device-Elevation` for an already-resolved device (§6.3). Re-reads
 * the parent's `role`, `family_id` and `token_version` in one query; any change
 * voids the elevation. A successful check moves the idle timer.
 */
export async function resolveElevation(
  resolved: { actor: DeviceActor; device: DeviceRow },
  header: string | null | undefined,
  now: Date
): Promise<ElevationResult> {
  const { resolveD1Elevation } = await import('@/lib/cloudflare/device-sessions')
  return resolveD1Elevation(resolved, header, now)
}

// ---------------------------------------------------------------------------
// Paired-device request authority

/**
 * True when the request comes from a paired shared device: the kill switch is
 * on and it carries a working device access cookie or a live refresh cookie.
 * Every route that issues a person `session_token` without an existing person
 * session (login, invite registration) refuses such requests (O-13).
 */
export async function isPairedDeviceRequest(
  request: CookieSource,
  now: Date,
  enabled: boolean
): Promise<boolean> {
  if (!enabled) return false
  const cookies = readDeviceCookies(request)
  if (!cookies.access && !cookies.refresh) return false
  return hasLiveDeviceCredential(cookies, now)
}
