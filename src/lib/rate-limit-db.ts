export interface RateLimitResult {
  allowed: boolean
  retryAfterMs: number
  remaining: number
}

// In-memory fallback for when prisma isn't ready (build-time, tests)
const memStore = new Map<string, { count: number; resetAt: number }>()

export async function checkRateLimit(
  key: string,
  maxAttempts = 10,
  windowMs = 15 * 60 * 1000
): Promise<RateLimitResult> {
  const now = Date.now()

  try {
    const { getD1Database } = await import('@/lib/cloudflare/database')
    const { checkD1RateLimit } = await import('@/lib/cloudflare/rate-limit')
    return await checkD1RateLimit(await getD1Database(), key, maxAttempts, windowMs, now)
  } catch {
    // An isolated Worker counter cannot enforce a deployment-wide limit.
    // Refuse while storage is unavailable, without logging keys/IPs.
    console.warn('D1 rate limit unavailable; request refused')
    return { allowed: false, retryAfterMs: windowMs, remaining: 0 }
  }

  // If prisma isn't ready (build-time, etc.) use the in-memory fallback
}

/**
 * Cleanup old rate limit entries. Call this from a cron job (or lazy on
 * each request) to prevent the table from growing unbounded.
 */
export async function cleanupRateLimits(): Promise<number> {
  const { getD1Database } = await import('@/lib/cloudflare/database')
  const result = await (await getD1Database()).prepare('DELETE FROM "RateLimitEntry" WHERE resetAt < ?1').bind(Date.now()).run()
  return result.meta.changes
}

/**
 * Read-only check: is `key` currently over `maxAttempts`? Does not count as an
 * attempt. Used for failure-only limits (e.g. failed logins per account),
 * where only failures are recorded via checkRateLimit.
 */
export async function isRateLimited(key: string, maxAttempts: number): Promise<RateLimitResult> {
  const now = Date.now()
  try {
    const { getD1Database } = await import('@/lib/cloudflare/database')
    const { isD1RateLimited } = await import('@/lib/cloudflare/rate-limit')
    return await isD1RateLimited(await getD1Database(), key, maxAttempts, now)
  } catch {
    console.warn('D1 rate limit unavailable; request refused')
    return { allowed: false, retryAfterMs: 60_000, remaining: 0 }
  }
}

/** Forget a key's window, e.g. after a successful login. */
export async function resetRateLimit(key: string): Promise<void> {
  try {
    const { getD1Database } = await import('@/lib/cloudflare/database')
    await (await getD1Database()).prepare('DELETE FROM "RateLimitEntry" WHERE key = ?1').bind(key).run()
  } catch {
    // Best effort as on PostgreSQL; an uncleared window still expires.
  }
  return
}
