import { choreExpansionDays, choreExpansionWindowSize } from '@/lib/chore-expansion-window'
import { nextDueDate, startOfDay } from '@/lib/chore-recurrence-dates'
export { nextDueDate, startOfDay } from '@/lib/chore-recurrence-dates'
import type { Prisma } from '@prisma/client'
import type { ChoreFrequency } from '@/types'
import { planRotationTurns } from '@/lib/chore-rotation'
import { eligibleChoreAssigneeInTx } from '@/lib/chore-member-subject'
import { lockHousehold } from '@/lib/household-lock'
import { eligibleProfileChoreAssigneeInTx } from '@/lib/chore-profile-assignee'
import { expandRoutineScheduleInTx } from '@/lib/routine-schedule-expansion'
const WINDOW_SIZE: Record<Exclude<ChoreFrequency, 'once'>, number> = {
  daily: 7,
  weekly: 4,
  monthly: 3,
}

/**
 * Keep a recurring series topped up to `windowSize` upcoming occurrences,
 * inside the caller's transaction.
 *
 * The series is identified by `recurrence_id` (the template's own id on the
 * template and on every occurrence it generates), NOT by matching
 * (title, assigned_to, due_date) — that key conflated two unrelated chores that
 * happened to share a title and date, silently swallowing one series' rows.
 *
 * `windowSize` means "how many upcoming occurrences to keep", where upcoming is
 * `due_date >= start of today` (the template counts, like any other row in the
 * series). Each run only creates enough rows to reach that count, and never a
 * date beyond the horizon: `windowSize` intervals after the later of today and
 * the template's first due date. Previously every run appended another
 * `windowSize` rows after the latest one, so a daily cron grew each series
 * without bound into the future.
 *
 * New dates continue from the LATEST occurrence already in the series (so the
 * series keeps advancing rather than re-deriving the first window forever),
 * skipping any date that has already passed — a series the cron has not
 * touched for a while resumes from today instead of back-filling overdue rows.
 *
 * The unique constraint on (recurrence_id, due_date) is the final guard, so two
 * concurrent runs cannot double-insert even if they race past the count.
 */
export async function expandSeriesInTx(
  tx: Prisma.TransactionClient,
  templateId: string,
  familyId: string,
  now: Date = new Date()
): Promise<number> {
  await lockHousehold(tx, familyId)
  const original = await tx.chore.findUnique({
    where: { id: templateId },
    select: {
      id: true,
      title: true,
      description: true,
      points: true,
      difficulty: true,
      frequency: true,
      weekly_days: true,
      family_id: true,
      assigned_to: true,
      assigned_member_id: true,
      member_subject_erased: true,
      created_by: true,
      due_date: true,
      icon: true,
      routine: true,
      routine_order: true,
      rotation_member_ids: true,
      recurrence_id: true,
      is_template: true,
    },
  })

  // Household-scoped: a template of another household is never expanded.
  if (!original || original.family_id !== familyId) return 0
  // Definitions are authoritative even when the historical root is a one-off.
  // Unsupported metadata never falls back to legacy snapshot fields.
  const definition = await tx.$queryRaw<{ routine_series_config: unknown }[]>`
    SELECT "routine_series_config" FROM "Chore" WHERE "id" = ${templateId} AND "family_id" = ${familyId}`
  if (definition.some(row => row.routine_series_config != null)) {
    return expandRoutineScheduleInTx(tx, original, definition[0].routine_series_config, startOfDay(now).toISOString().slice(0, 10))
  }
  if (original.frequency === 'once') return 0
  const assignedTo = original.assigned_to

  // A profile series is a gated, canonical member-owned template. Never pass
  // it through the account resolver: an unavailable profile stops future
  // expansion rather than inventing a User or account assignment.
  const profileMemberId = original.assigned_member_id
  if (assignedTo === null) {
    if (!profileMemberId || original.member_subject_erased || original.recurrence_id !== original.id || !original.is_template || original.rotation_member_ids.length > 0) return 0
    if (!await eligibleProfileChoreAssigneeInTx(tx, familyId, profileMemberId)) return 0
  }

  const windowSize = choreExpansionWindowSize(original.frequency, original.weekly_days)
  if (!windowSize) return 0
  const seriesId = original.id, today = startOfDay(now)
  const upcoming = await tx.chore.findMany({
    where: { family_id: familyId, recurrence_id: seriesId, due_date: { gte: today } },
    select: { due_date: true }, orderBy: [{ due_date: 'asc' }, { id: 'asc' }], take: windowSize,
  })
  if (upcoming.length >= windowSize) return 0
  const latest = await tx.chore.findFirst({
    where: { family_id: familyId, recurrence_id: seriesId },
    orderBy: [{ due_date: 'desc' }, { id: 'desc' }], select: { due_date: true, rotation_index: true },
  })
  const candidates = choreExpansionDays(original, upcoming, latest, now)

  if (candidates.length === 0) return 0

  if (assignedTo === null) {
    const occurrences = candidates.map((due_date) => ({
      family_id: familyId,
      title: original.title,
      description: original.description,
      points: original.points,
      difficulty: original.difficulty,
      frequency: 'once',
      assigned_to: null,
      assigned_member_id: profileMemberId,
      member_subject_erased: false,
      rotation_index: null,
      created_by: original.created_by,
      icon: original.icon,
      routine: original.routine,
      routine_order: original.routine_order,
      due_date,
      status: 'pending',
      recurrence_id: seriesId,
      is_template: false,
      routine_stack_id: null,
    }))
    const { count } = await tx.chore.createMany({
      data: occurrences,
      skipDuplicates: true,
    })
    return count
  }

  // Take turns (O-39, src/lib/chore-rotation.ts): each new copy takes the
  // place after the latest occurrence, in due-date order. Members no longer
  // eligible in the household are skipped. If nobody is eligible, retain the
  // history and create no new work; never fall back to a removed owner.
  const rotation = original.rotation_member_ids ?? []
  const assignees = new Map<string, { assigned_to: string; assigned_member_id?: string }>()
  for (const id of new Set(rotation.length ? rotation : [assignedTo])) {
    const subject = await eligibleChoreAssigneeInTx(tx, familyId, id, { requireCanonical: !!original.assigned_member_id })
    if (subject) assignees.set(id, subject)
  }
  if (assignees.size === 0) return 0
  let turns: Array<{ index: number; assignee: string | null }> = []
  if (rotation.length > 0) {
    const members = await tx.user.findMany({
      where: { id: { in: rotation }, family_id: familyId },
      select: { id: true },
    })
    const active = new Set(members.map((m) => m.id).filter(id => assignees.has(id)))
    turns = planRotationTurns(rotation, latest?.rotation_index ?? null, candidates.length, (id) => active.has(id))
  }

  const occurrences = candidates.map((due_date, i) => ({
    family_id: familyId,
    title: original.title,
    description: original.description,
    points: original.points,
    difficulty: original.difficulty,
    // Instances are one-offs: only the template recurs, so the cron can
    // never mistake a generated row for a template.
    frequency: 'once',
    ...assignees.get(turns[i]?.assignee ?? assignedTo)!,
    rotation_index: turns[i]?.index ?? null,
    created_by: original.created_by,
    // Picture routines (#272): every occurrence keeps the template's picture and step.
    icon: original.icon,
    routine: original.routine,
    routine_order: original.routine_order,
    due_date,
    status: 'pending',
    recurrence_id: seriesId,
    is_template: false,
  }))

  const { count } = await tx.chore.createMany({
    data: occurrences,
    skipDuplicates: true,
  })
  return count
}

/**
 * Generate occurrences for one recurring template, idempotently, in its own
 * transaction. See `expandSeriesInTx` for the window rules.
 */
export async function expandRecurringChores(
  template: { id: string; frequency: string },
  familyId: string,
  now: Date = new Date()
): Promise<number> {
  if (template.frequency === 'once') return 0
  if (!WINDOW_SIZE[template.frequency as Exclude<ChoreFrequency, 'once'>]) return 0

  const { expandD1RecurringSeries } = await import('@/lib/cloudflare/recurring-chores')
  return expandD1RecurringSeries(template.id, familyId, now)
}

/**
 * Expand recurring TEMPLATES for a family. Used by the daily cron.
 *
 * Only rows flagged `is_template` are expanded — not "any row whose frequency
 * is not once". That distinction matters: before this change, legacy rows
 * generated by the old expander still carried a non-`once` frequency, so a
 * deploy that made the cron reachable would have re-expanded every one of them
 * and multiplied the whole table. Selecting on the explicit flag means a
 * legacy row is inert until it is deliberately adopted as a template.
 */
export async function expandAllRecurringChores(familyId: string, now: Date = new Date()): Promise<number> {
  const { expandAllD1RecurringChores } = await import('@/lib/cloudflare/recurring-chores')
  return expandAllD1RecurringChores(familyId, now)
}

/**
 * Most series one lazy top-up looks at. A household has a handful of
 * recurring chores; the cap only bounds a page load if something goes wrong.
 */
export const MAX_SERIES_PER_TOP_UP = 100

/**
 * Attempt a bounded foreground top-up for a household, on read.
 * The default legacy path starts at the first100 IDs. The separately gated
 * fair path resumes a household-owned attempted position across visits.
 * Neither a bounded visit nor an inserted count proves every series is full.
 *
 * There is no scheduler (AGENTS.md: no cron without approval), so a series is
 * otherwise only extended when it is created, when one of its chores is
 * completed (`completeChore`) or when someone calls the unscheduled cron
 * route. A series nobody ticks for a few weeks would run out. The chores page
 * and the Today board call this before they read, so the window is refilled
 * whenever someone looks.
 *
 * Idempotent and bounded like `expandSeriesInTx` (at most the window per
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

/** The chore fields a frequency edit reads. */
export type FrequencyEditChore = {
  id: string
  family_id: string
  frequency: string
  recurrence_id: string | null
  assigned_to?: string | null
  assigned_member_id?: string | null
  weekly_days?: number[]
}
