export const CHORE_STREAK_ASSIGNEE_BATCH = 200;

/** Preserve the board's current server-local-midnight -> UTC-day key policy.
 * A household-timezone redesign is separate from this payload reduction.
 */
export function choreStreakDays(now: Date): string[] {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid streak date");
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(today);
    day.setDate(today.getDate() - i);
    return day.toISOString().slice(0, 10);
  });
}

export async function readChoreStreaks(
  familyId: string,
  visibleAssignees: readonly (string | null | undefined)[],
  now = new Date(),
): Promise<Record<string, number>> {
  const { readD1ChoreStreaks } = await import("@/lib/cloudflare/chore-read-policy");
  return readD1ChoreStreaks(familyId, visibleAssignees, now);
}
