import { hashIdempotentRequest } from '@/lib/idempotency-hash'
export { hashIdempotentRequest } from '@/lib/idempotency-hash'
import { NextResponse } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { IDEMPOTENCY_TTL_MS, IDEMPOTENCY_LOCK_TIMEOUT_MS, IDEMPOTENCY_PRUNE_PROBABILITY, IDEMPOTENCY_HEADER, isValidIdempotencyKey } from '@/lib/idempotency-key'

export { IDEMPOTENCY_TTL_MS, IDEMPOTENCY_LOCK_TIMEOUT_MS, IDEMPOTENCY_PRUNE_PROBABILITY } from '@/lib/idempotency-key'
/** Stored response bodies larger than this (serialised) are replaced by `{ success: true }`. */
export const IDEMPOTENCY_MAX_BODY_CHARS = 8 * 1024

/** Replaceable for tests; production uses the wall clock and Math.random. */
export const idempotencyRuntime = {
  now: (): Date => new Date(),
  random: (): number => Math.random(),
}

export type IdempotencyErrorCode =
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_INVALID'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'IDEMPOTENCY_IN_PROGRESS'

const MESSAGES: Record<IdempotencyErrorCode, string> = {
  IDEMPOTENCY_KEY_REQUIRED: 'This request needs an Idempotency-Key header.',
  IDEMPOTENCY_KEY_INVALID: 'The Idempotency-Key header is not valid.',
  IDEMPOTENCY_KEY_REUSED: 'This Idempotency-Key was already used for a different request.',
  IDEMPOTENCY_IN_PROGRESS: 'The original request with this Idempotency-Key is still being processed.',
}

export function idempotencyError(code: IdempotencyErrorCode): NextResponse {
  const status =
    code === 'IDEMPOTENCY_KEY_INVALID' || code === 'IDEMPOTENCY_KEY_REQUIRED'
      ? 400
      : code === 'IDEMPOTENCY_KEY_REUSED'
        ? 422
        : 409
  const retryable = code === 'IDEMPOTENCY_IN_PROGRESS'
  const headers: Record<string, string> = { 'Cache-Control': 'private, no-store' }
  if (retryable) headers['Retry-After'] = '1'
  return NextResponse.json({ error: { code, message: MESSAGES[code], retryable } }, { status, headers })
}

/** Result of a route's effect, turned into a response by the helper. */
export interface EffectResult {
  status: number
  body: unknown
}

export interface IdempotencyContext {
  /** `user:<userId>` for a person session. */
  scope: string
  familyId: string
  userId: string | null
  /** Fixed action name, e.g. `list-item.update`. Part of the request hash. */
  action: string
}

type RecordDelegate = Pick<PrismaClient['idempotencyRecord'], 'create' | 'findFirst' | 'findMany' | 'update' | 'updateMany' | 'deleteMany'>
export type IdempotencyDb = { idempotencyRecord: RecordDelegate }

/**
 * Reads the optional `Idempotency-Key` header. `key: null` without an error
 * means the client sent none; an invalid value is a 400.
 */
export function readIdempotencyKey(request: { headers: Headers }): { key: string | null; error: NextResponse | null } {
  const raw = request.headers.get(IDEMPOTENCY_HEADER)
  if (raw === null) return { key: null, error: null }
  const value = raw.trim()
  if (!isValidIdempotencyKey(value)) return { key: null, error: idempotencyError('IDEMPOTENCY_KEY_INVALID') }
  return { key: value, error: null }
}

/**
 * What the effect learns about its own run. `recordId` is the
 * `IdempotencyRecord.id` holding the lock (null without a key). It is stable
 * for the life of the key, including a takeover after a crash, so an effect
 * can stamp it on the rows it writes (e.g. `ListItem.source_request_id`).
 */
export interface EffectRun {
  recordId: string | null
}

/**
 * Optional live authorization for a completed replay. The callback belongs to
 * the route because it may need an actor/household lock before returning a
 * previously stored response.
 */
export type ReplayGuard = () => Promise<EffectResult | null>
/** Optional live projection of a completed response; the stored receipt is unchanged. */
export type ReplayTransform = (result: EffectResult) => Promise<EffectResult> | EffectResult
