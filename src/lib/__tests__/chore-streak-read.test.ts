/** Authored source only; no database/performance acceptance implied. */
import { choreStreakDays, readChoreStreaks, CHORE_STREAK_ASSIGNEE_BATCH } from "../chore-streak-read";
const now = new Date("2026-10-24T12:00:00.000Z");
const days = choreStreakDays(now);
it.each([
  [{ assigned_to: "foreign-account", day: days[0] }],
  [{ assigned_to: "account-a", day: "1900-01-01" }],
  [{ assigned_to: "account-a", day: days[0] }, { assigned_to: "account-a", day: days[0] }],
  Array.from({ length: 8 }, () => ({ assigned_to: "account-a", day: days[0] })),
].map(rows => [rows] as const))("fails closed for out-of-scope/duplicate/oversized projections", async rows => {
  const $queryRaw = jest.fn(async () => rows);
  await expect(readChoreStreaks("family-a", ["account-a"], now)).rejects.toThrow();
});
