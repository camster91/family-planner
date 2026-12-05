/**
 * Which chores belong on "today" lists and counts (owner decision 2026-11-19).
 *
 * Before, the Today board, the Today summary and Chores › Today counted only
 * chores due on the viewer's local day, while the kid home also listed older
 * open chores. An open chore due three days ago ("Mow the lawn") was on the
 * teen's home but missing from Today, so the two disagreed ("2 chores left"
 * against 3). Now every surface uses this one rule: today's chores plus any
 * still-open chore whose due day has passed, shown with an "Overdue" label.
 *
 * Day keys are `YYYY-MM-DD`: the chore's stored UTC date-only day and the
 * viewer's local day (src/lib/dates.ts, O-31). Done chores from earlier days
 * never come back here.
 */
import { toDateOnlyUTC } from '@/lib/dates'

export const OPEN_CHORE_STATUSES = ['pending', 'in_progress', 'overdue'] as const

export function isOpenChoreStatus(status: string): boolean {
  return (OPEN_CHORE_STATUSES as readonly string[]).includes(status)
}

/** Still open and due before the viewer's local today. */
export function isOverdueChore(dueDay: string, status: string, todayKey: string): boolean {
  return dueDay < todayKey && isOpenChoreStatus(status)
}

/** Due on the viewer's local today, or overdue and still open. */
export function belongsToToday(dueDay: string, status: string, todayKey: string): boolean {
  return dueDay === todayKey || isOverdueChore(dueDay, status, todayKey)
}

/** Bound on the extra overdue rows a Today read adds (newest due first). */
export const MAX_OVERDUE_CHORES = 40

/**
 * The calendar days that are "today" somewhere right now: from UTC−12 to
 * UTC+14, as `YYYY-MM-DD`. A shared tablet's zone is not known to the server,
 * so a chore counts as due today when its date-only due day is one of these
 * (at most three days, usually two). Anything older or later is refused.
 */
export function daysThatAreTodaySomewhere(now: Date): Set<string> {
  const days = new Set<string>()
  for (const offsetHours of [-12, 0, 14]) {
    days.add(toDateOnlyUTC(new Date(now.getTime() + offsetHours * 60 * 60 * 1000)))
  }
  return days
}

/**
 * The shared tablet may tick off only chores due today somewhere (owner
 * decision O-4, SHARED_DEVICE.md). The board also lists older open chores as
 * "Overdue" (2026-11-19); the tablet shows those without a tick button rather
 * than offering a tap the server refuses with CHORE_NOT_DUE_TODAY.
 */
export function isDueTodaySomewhere(dueDate: Date | string, now: Date): boolean {
  return daysThatAreTodaySomewhere(now).has(toDateOnlyUTC(dueDate))
}
