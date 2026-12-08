export { nextDueDate, startOfDay } from '@/lib/chore-recurrence-dates'
/**
 * Attempt a bounded foreground top-up for a household, on read.
 * The default legacy path starts at the first100 IDs. The separately gated
 * fair path resumes a household-owned attempted position across visits.
 * Neither a bounded visit nor an inserted count proves every series is full.
 *
 * There is no scheduler (AGENTS.md: no cron without approval), so a series is
 * otherwise only extended when it is created, when one of its chores is
 * completed (the D1 completion adapter) or when someone calls the cron
 * route. A series nobody ticks for a few weeks would run out. The chores page
 * and the Today board call this before they read, so the window is refilled
 * whenever someone looks.
 *
 * Idempotent and bounded like `expandD1RecurringSeries` (at most the window per
 * series, never past the horizon; the (recurrence_id, due_date) unique key
 * guards concurrent loads). Never throws: a failure is logged and the page
 * renders what is already there.
 */
export async function topUpHouseholdSeries(familyId: string, now: Date = new Date()): Promise<number> {
  const { topUpD1HouseholdSeries } = await import('@/lib/cloudflare/recurring-chores')
  return topUpD1HouseholdSeries(familyId, now)
  // Explicit once-only routine recovery has its own bounded pass. It neither
  // changes legacy once semantics nor consumes the repeating-template budget.
}
