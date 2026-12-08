import {
  ScheduleReviewError,
  scheduleReviewSnapshot,
  planScheduleReview,
  requireScheduleIntentAge,
  scheduleMoveCommand,
  type ScheduleReviewScope,
  type ScheduleMoveCommand,
  type ScheduleReviewQuery,
} from "./conflict-review";
import {
  scheduleEventToken,
  scheduleSnapshotToken,
  type ScheduleComparisonRow,
} from "./schedule-source";
import {
  scheduleStatusToken,
  assessScheduleSourceCoverage,
  type ScheduleSourceStatus,
} from "./schedule-status";
export { SCHEDULE_SOURCE_FRESHNESS_MS } from "./schedule-status";
export type ScheduleActor = {
  userId: string;
  familyId: string;
  tokenVersion: number;
};

/** Shared projection; each backend owns authorization and snapshot consistency. */
export function buildScheduleSnapshot(
  actor: ScheduleActor,
  role: "parent" | "teen" | "child",
  scope: ScheduleReviewScope,
  rows: ScheduleComparisonRow[],
  statuses: ScheduleSourceStatus[],
  now: Date,
) {
  const statusToken = scheduleStatusToken(statuses);
  if (!rows.some((row) => row.id === scope.targetId))
    throw new ScheduleReviewError("MISSING");
  const { capped, sourcesUnavailable, missingSource } =
    assessScheduleSourceCoverage(rows, statuses, now);
  const coverage = {
    complete: !capped && !sourcesUnavailable,
    recurrence: rows.some((row) => row.recurrence !== null)
      ? ("stored-only" as const)
      : ("complete" as const),
    sourcesUnavailable,
    capped,
  };
  const events = rows.slice(0, 500).map((row) => ({
    id: row.id,
    title: Array.from(row.title.normalize("NFC")).slice(0, 240).join(""),
    start: row.start.toISOString(),
    end: row.end.toISOString(),
    sourceToken: scheduleEventToken(actor.familyId, {
      id: row.id,
      generation: row.generation,
      epoch: row.epoch,
    }),
    origin: row.sourceSubscriptionId
      ? ("subscribed" as const)
      : row.sourceConnectionId
        ? ("connected" as const)
        : ("local" as const),
    repeating: row.recurrence !== null,
    canMove:
      role === "parent" &&
      !row.sourceSubscriptionId &&
      row.recurrence === null &&
      !missingSource,
  }));
  const owner = { userId: actor.userId, familyId: actor.familyId };
  const parsedSnapshot = scheduleReviewSnapshot.safeParse({
    protocol: "herewoven.schedule-review.v1",
    owner,
    role: role,
    timeZone: scope.timeZone,
    range: scope.range,
    coverage,
    events,
    snapshotToken: scheduleSnapshotToken({
      owner,
      role: role,
      tokenVersion: actor.tokenVersion,
      sourceStatusToken: statusToken,
      timeZone: scope.timeZone,
      range: scope.range,
      coverage,
      events,
    }),
  });
  if (!parsedSnapshot.success) throw new ScheduleReviewError("UNAVAILABLE");
  return {
    snapshot: parsedSnapshot.data,
    compared: rows.map(({ id, generation, epoch }) => ({
      id,
      generation,
      epoch,
    })),
    sourceStatuses: statuses,
  };
}
export function scopeForScheduleCommand(
  command: ScheduleReviewQuery,
): ScheduleReviewScope {
  return {
    targetId: command.target.id,
    range: command.range,
    timeZone: command.timeZone,
  };
}
export function requireScheduleOwner(
  command: ScheduleReviewQuery,
  actor: ScheduleActor,
) {
  if (
    command.owner.userId !== actor.userId ||
    command.owner.familyId !== actor.familyId
  )
    throw new ScheduleReviewError("FORBIDDEN");
}
export function requireScheduleMove(
  snapshot: ReturnType<typeof scheduleReviewSnapshot.parse>,
  command: ScheduleMoveCommand,
  now: Date,
) {
  requireScheduleIntentAge(command, now);
  // Effect/age fields belong to the strict command, not the strict read query.
  const intent = scheduleMoveCommand.parse(command);
  const plan = planScheduleReview(
    snapshot,
    {
      protocol: intent.protocol,
      owner: intent.owner,
      range: intent.range,
      timeZone: intent.timeZone,
      snapshotToken: intent.snapshotToken,
      target: intent.target,
      buffers: intent.buffers,
      otherBuffers: intent.otherBuffers,
      windows: intent.windows,
      gridMinutes: intent.gridMinutes,
    },
    now,
  );
  if (
    !plan.canApply ||
    !plan.alternatives.some(
      (row) => row.start === command.start && row.end === command.end,
    )
  )
    throw new ScheduleReviewError("STALE");
  return plan;
}
