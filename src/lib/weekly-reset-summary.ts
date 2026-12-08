import { addDaysToKey } from "@/lib/local-day-key";
import { parseDateOnly } from "@/lib/dates";
import { zonedWallTimeToUtc } from "@/lib/calendar-import/timezone";
import {
  type WeeklyResetScope
} from "@/lib/weekly-reset";
import {
  weeklyResetSummary
} from "@/lib/weekly-reset-summary-contract";
export {
  weeklyResetSummaryQuery,
  weeklyResetSummary,
} from "@/lib/weekly-reset-summary-contract";

function midnight(day: string, timeZone: string) {
  const [year, month, date] = day.split("-").map(Number);
  return zonedWallTimeToUtc(
    { year, month, day: date, hour: 0, minute: 0, second: 0 },
    timeZone,
  );
}
export function weeklyResetWindow(scope: WeeklyResetScope) {
  const end = addDaysToKey(scope.weekStart, 7);
  return {
    dateStart: parseDateOnly(scope.weekStart)!,
    dateEnd: parseDateOnly(end)!,
    instantStart: midnight(scope.weekStart, scope.timeZone),
    instantEnd: midnight(end, scope.timeZone),
  };
}
