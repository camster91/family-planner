/**
 * Commit and undo for the review-first event import (#270).
 *
 * The reviewed events are created here, server-side, in one transaction,
 * under `withIdempotency` (the client sends one `Idempotency-Key` per batch),
 * so a retry after a lost response replays the original result instead of
 * creating the events twice. The response carries an undo token: an HMAC
 * (key derived from JWT_SECRET with a purpose label) over the user, household,
 * event ids and commit time. Undo accepts only that token, so it can remove
 * exactly the events of one import made by the caller in the last 10 minutes;
 * it can never be pointed at an event created by hand through
 * `POST /api/events` (whose delete stays parent-only).
 */
import crypto from 'crypto'
import { z } from 'zod'
import { getJwtSecret } from '@/lib/auth'
import { createEventSchema } from '@/lib/validations'
import { EVENT_IMPORT_MAX_SUGGESTIONS, EVENT_IMPORT_UNDO_WINDOW_MS } from '@/lib/event-import'

/** Idempotency action name; part of the stored request hash. */
export const EVENT_IMPORT_COMMIT_ACTION = 'calendar.import-commit'
/** Activity type of one committed import; its metadata lets a crashed commit converge. */
export const EVENT_IMPORT_ACTIVITY_TYPE = 'events_imported'

/** One reviewed event: the same field rules as `POST /api/events` (no type or recurrence). */
export const commitEventSchema = createEventSchema
  .pick({ title: true, description: true, start_time: true, end_time: true, location: true, all_day: true })
  .strict()

export const commitSchema = z
  .object({ events: z.array(commitEventSchema).min(1).max(EVENT_IMPORT_MAX_SUGGESTIONS) })
  .strict()

export type CommitInput = z.infer<typeof commitSchema>

export const undoSchema = z.object({ token: z.string().min(1).max(4096) }).strict()

/**
 * The same range rules as `POST /api/events`: real instants, and an end (which
 * defaults to the start) not before the start. Returns the first problem.
 */
export function checkCommitRanges(input: CommitInput): string | null {
  for (const [i, e] of input.events.entries()) {
    const start = new Date(e.start_time)
    const end = e.end_time ? new Date(e.end_time) : start
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return `Event ${i + 1}: invalid start or end time`
    if (end < start) return `Event ${i + 1}: end time must be after start time`
    if (e.all_day && !(end > start)) return `Event ${i + 1}: an all-day event needs an end after its start`
  }
  return null
}

// ---------------------------------------------------------------------------
// Undo token

const TOKEN_VERSION = 'v1'
/** Allowed clock skew for a token time slightly in the future (multiple app instances). */
const FUTURE_SKEW_MS = 60 * 1000

function tokenKey(): Buffer {
  // Purpose-bound key: never usable as, or derivable from, a session JWT signature.
  return crypto.createHmac('sha256', getJwtSecret()).update('family-planner:event-import-undo:v1').digest()
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url')
}

export interface UndoClaims {
  userId: string
  familyId: string
  eventIds: string[]
  /** Commit time, ms since epoch. */
  createdAt: number
}

export function signUndoToken(claims: UndoClaims): string {
  const payload = b64url(
    JSON.stringify({ u: claims.userId, f: claims.familyId, e: [...claims.eventIds].sort(), t: claims.createdAt })
  )
  const mac = crypto.createHmac('sha256', tokenKey()).update(`${TOKEN_VERSION}.${payload}`).digest()
  return `${TOKEN_VERSION}.${payload}.${b64url(mac)}`
}

export type UndoTokenCheck =
  | { ok: true; eventIds: string[]; createdAt: number }
  | { ok: false; reason: 'invalid' | 'expired' }

/**
 * Verify the MAC (constant time), that the token was issued to this user in
 * this household, and the 10-minute window. Any tampering, another person's
 * token or a malformed value is `invalid`.
 */
export function verifyUndoToken(
  token: string,
  actor: { userId: string; familyId: string },
  now: number = Date.now()
): UndoTokenCheck {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return { ok: false, reason: 'invalid' }
  const expected = crypto.createHmac('sha256', tokenKey()).update(`${parts[0]}.${parts[1]}`).digest()
  let given: Buffer
  try {
    given = Buffer.from(parts[2], 'base64url')
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { ok: false, reason: 'invalid' }

  let claims: { u?: unknown; f?: unknown; e?: unknown; t?: unknown }
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  const ids = claims.e
  if (
    claims.u !== actor.userId ||
    claims.f !== actor.familyId ||
    typeof claims.t !== 'number' ||
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > EVENT_IMPORT_MAX_SUGGESTIONS ||
    !ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)
  ) {
    return { ok: false, reason: 'invalid' }
  }
  if (claims.t > now + FUTURE_SKEW_MS) return { ok: false, reason: 'invalid' }
  if (now - claims.t > EVENT_IMPORT_UNDO_WINDOW_MS) return { ok: false, reason: 'expired' }
  return { ok: true, eventIds: ids as string[], createdAt: claims.t }
}

// ---------------------------------------------------------------------------
// Commit

export interface CommitResponse {
  eventIds: string[]
  count: number
  undoToken: string
  /** ISO time after which Undo is refused. */
  undoExpiresAt: string
}

export interface CommitActor {
  id: string
  family_id: string
  name: string
}
