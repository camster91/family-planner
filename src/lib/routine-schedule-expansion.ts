/** Canonical routine top-up window. The D1 expansion
 * (src/lib/cloudflare/recurring-chores.ts) writes the rows. */
import {
  routineStepSeriesConfig,
  firstRoutineOccurrence,
  nextRoutineOccurrence,
  type RoutineStepSeriesConfig,
} from "@/lib/routine-schedule";

/** Bounded date-only window. Retained off-schedule evidence never suppresses a slot. */
export function routineExpansionDays(
  definition: RoutineStepSeriesConfig,
  today: string,
): string[] {
  const value = routineStepSeriesConfig.parse(definition);
  if (value.state !== "active") return [];
  const schedule = value.schedule;
  const floor = [today, value.effective_on].sort().at(-1)!;
  // Once means its reviewed day, never a fresh task on every later page load.
  if (schedule.frequency === "once") {
    const reviewedDay = [schedule.starts_on!, value.effective_on]
      .sort()
      .at(-1)!;
    return reviewedDay < today ? [] : [reviewedDay];
  }
  const size =
    schedule.frequency === "daily"
      ? 7
      : schedule.frequency === "weekly"
        ? 4 * schedule.weekly_days.length
        : schedule.frequency === "monthly"
          ? 3
          : 1;
  const days: string[] = [];
  let cursor: string | null = firstRoutineOccurrence(schedule, today, floor);
  while (cursor && days.length < size) {
    days.push(cursor);
    cursor = nextRoutineOccurrence(schedule, cursor);
  }
  return days;
}
