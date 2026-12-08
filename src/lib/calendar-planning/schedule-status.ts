import { createHash } from "node:crypto";
import { z } from "zod";
import { memberIdentityIdSchema as id } from "@/lib/member-subject-contract";
export const scheduleSourceStatus = z
  .object({
    kind: z.enum(["subscription", "connection"]),
    id,
    status: z.string().max(40),
    checkedAt: z.date().nullable(),
    updatedAt: z.date(),
    generation: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type ScheduleSourceStatus = z.infer<typeof scheduleSourceStatus>;

export function scheduleStatusToken(statuses: ScheduleSourceStatus[]) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        statuses
          .map((row) => [
            row.kind,
            row.id,
            row.status,
            row.checkedAt?.toISOString() ?? null,
            row.updatedAt.toISOString(),
            row.generation,
          ])
          .sort((a, b) => {
            const left = JSON.stringify(a),
              right = JSON.stringify(b);
            return left < right ? -1 : left > right ? 1 : 0;
          }),
      ),
    )
    .digest("hex");
}

/** Shared source policy for rescheduling and food planning. No provider refresh. */
export const SCHEDULE_SOURCE_FRESHNESS_MS = 24 * 60 * 60 * 1000;
export function assessScheduleSourceCoverage(
  rows: readonly {
    sourceSubscriptionId: string | null;
    sourceConnectionId: string | null;
  }[],
  statuses: ScheduleSourceStatus[],
  now: Date,
) {
  const localSources = new Set(statuses.map((row) => `${row.kind}:${row.id}`));
  const missingSource = rows.some(
    (row) =>
      (row.sourceSubscriptionId &&
        !localSources.has(`subscription:${row.sourceSubscriptionId}`)) ||
      (row.sourceConnectionId &&
        !localSources.has(`connection:${row.sourceConnectionId}`)),
  );
  const sourcesUnavailable =
    statuses.some(
      (row) =>
        row.status !== "ok" ||
        row.checkedAt === null ||
        !Number.isFinite(+now) ||
        +now - +row.checkedAt > SCHEDULE_SOURCE_FRESHNESS_MS ||
        +row.checkedAt - +now > 60000,
    ) || !!missingSource;
  return {
    capped: rows.length > 500 || statuses.length > 100,
    sourcesUnavailable,
    missingSource: !!missingSource,
  };
}
