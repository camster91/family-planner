/**
 * HTTP glue shared by the two deletion routes (`DELETE /api/users` for one
 * account, `DELETE /api/family` for the household): fresh authorization
 * (current password), typed confirmation, rate limit, Idempotency-Key and the
 * cleared session cookie. Contract: docs/product/ACCOUNT_DELETION.md.
 */
import { NextResponse } from 'next/server'
import { verifyPassword } from '@/lib/auth'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { confirmationMatches, type AccountDeletionCode } from '@/lib/account-deletion-shared'
import { QUEUE_RETIREMENT_HEADER } from '@/lib/queue-owner-contract'
import { queueHouseholdScope } from '@/lib/queue-owner-server'
import { getD1Database } from '@/lib/cloudflare/database'
import { findD1PasswordUser } from '@/lib/cloudflare/accounts'

/** Password attempts per member per window, across both deletion routes. */
const ATTEMPTS = 5
const WINDOW_MS = 15 * 60 * 1000

export function deletionError(status: number, code: AccountDeletionCode, error: string): NextResponse {
  return NextResponse.json({ error, code }, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

/**
 * Re-authorize a destructive request: the member's current password and the
 * typed confirmation (`expected`). Returns an error response, or null to go on.
 */
export async function checkFreshAuthorization(
  userId: string,
  body: { password?: unknown; confirmation?: unknown },
  expected: string
): Promise<NextResponse | null> {
  if (typeof body.password !== 'string' || body.password.length === 0) {
    return deletionError(400, 'PASSWORD_REQUIRED', 'Enter your password to continue.')
  }
  if (!confirmationMatches(body.confirmation, expected)) {
    return deletionError(400, 'CONFIRMATION_MISMATCH', `Type ${expected} exactly to confirm.`)
  }
  const limit = await checkRateLimit(`account-delete:${userId}`, ATTEMPTS, WINDOW_MS)
  if (!limit.allowed) {
    const res = deletionError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.')
    res.headers.set('Retry-After', String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))))
    return res
  }
  const user = await findD1PasswordUser(await getD1Database(), userId)
  if (!user?.password || !(await verifyPassword(body.password, user.password))) {
    return deletionError(400, 'INVALID_PASSWORD', 'That password is not right.')
  }
  return null
}

/** Common successful destructive-response headers/cookie for the native path.
 * Native D1 cannot use the Prisma idempotency wrapper because the User and
 * household rows are removed by the same batch. */
export function nativeDeletionResponse(opts: { userId: string; familyId: string | null; action: 'account.delete' | 'household.delete' }, body: unknown, status = 200): NextResponse {
  const response = NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
  if (status >= 200 && status < 300) {
    response.headers.set(QUEUE_RETIREMENT_HEADER, JSON.stringify([
      { mode: 'generation', ownerId: opts.userId, throughGeneration: Number.MAX_SAFE_INTEGER },
      ...(opts.action === 'household.delete' && opts.familyId ? [{ mode: 'household', householdScope: queueHouseholdScope(opts.familyId) }] : []),
    ]))
    response.cookies.set('session_token', '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 })
  }
  return response
}
