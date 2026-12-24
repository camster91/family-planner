import { createHmac } from 'node:crypto'

/**
 * The secret the Worker's own daily trigger uses to call the recurring-chores
 * cron route. CRON_SECRET wins when it is set. Without it, both sides work out
 * the same value from JWT_SECRET, so the daily job runs with nothing extra to
 * set up. The value is one-way: it does not reveal JWT_SECRET, and it opens
 * only that route (the morning summary still needs CRON_SECRET itself).
 * Null when neither is set.
 */
export function scheduledJobSecret(env: { CRON_SECRET?: string; JWT_SECRET?: string }): string | null {
  const own = env.CRON_SECRET?.trim()
  if (own) return own
  const base = env.JWT_SECRET?.trim()
  return base ? createHmac('sha256', base).update('herewoven:scheduled-jobs:v1').digest('hex') : null
}
