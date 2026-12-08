import { xpForNextLevel } from './gamification'

export * from './gamification'

export type AwardChoreXPResult = {
  xpGained: number
  newXp: number
  newLevel: number
  levelUp: boolean
  streak: number
  bestStreak: number
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * Whole calendar days between two instants, compared as UTC dates only.
 *
 * The streak is a calendar-day streak: what matters is WHICH day each chore
 * was verified on, not how many hours apart. UTC is used deliberately — the
 * server has no per-user time zone, and UTC is stable regardless of where the
 * process runs. A family near a UTC day boundary may therefore see "today"
 * roll over at a local time other than midnight; that is accepted.
 */
export function utcDayDiff(from: Date, to: Date): number {
  const a = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())
  const b = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate())
  return Math.round((b - a) / MS_PER_DAY)
}

/**
 * Next streak value for a chore verified at `now`.
 *
 *   - same UTC day as the last verified chore -> unchanged (at least 1)
 *   - the previous UTC day                    -> +1
 *   - anything older, or no previous chore    -> reset to 1
 *
 * Previously every verified chore within 48h added 1, so verifying five chores
 * in one afternoon counted as a five-day streak.
 */
export function nextStreak(previousStreak: number, lastChoreDate: Date | null, now: Date): number {
  if (!lastChoreDate) return 1
  const days = utcDayDiff(lastChoreDate, now)
  // days < 0 only under clock skew; treat it as the same day.
  if (days <= 0) return Math.max(previousStreak, 1)
  if (days === 1) return previousStreak + 1
  return 1
}

/** Level implied by an XP total, never lower than the current level. */
export function levelForXp(xp: number, currentLevel: number): number {
  let level = Math.max(currentLevel, 1)
  while (xp >= xpForNextLevel(level)) level += 1
  return level
}
