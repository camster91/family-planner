import { createHash } from "node:crypto";
import { z } from "zod";
import { memberIdentityIdSchema as id } from "@/lib/member-subject-contract";
import {
  SCHEDULE_REVIEW_PROTOCOL,
  ScheduleReviewError,
  type ScheduleReviewSnapshot,
  type ScheduleReviewEvent,
} from "./conflict-review";
const epoch = z.number().int().min(0).max(2147483646);
const generation = z.string().uuid();
const source = z.object({ id, generation, epoch }).strict();
export type ScheduleEventSource = z.infer<typeof source>;
export function scheduleEventToken(
  familyId: string,
  raw: ScheduleEventSource,
): string {
  // Database readers also carry times and source metadata. Validate the exact
  // version projection; those extra canonical fields are not token inputs.
  const value = source.safeParse({
    id: raw?.id,
    generation: raw?.generation,
    epoch: raw?.epoch,
  });
  if (!value.success || !id.safeParse(familyId).success)
    throw new ScheduleReviewError("UNAVAILABLE");
  return createHash("sha256")
    .update(
      JSON.stringify([
        SCHEDULE_REVIEW_PROTOCOL,
        "event",
        familyId,
        value.data.id,
        value.data.generation,
        value.data.epoch,
      ]),
    )
    .digest("hex");
}

export type ScheduleComparisonRow = ScheduleEventSource & {
  title: string;
  start: Date;
  end: Date;
  recurrence: string | null;
  sourceSubscriptionId: string | null;
  sourceConnectionId: string | null;
};

/** Fingerprint exact authorized scope and sorted canonical insertion/material
 * versions, not content. A browser cannot turn this metadata into permission. */
export function scheduleSnapshotToken(input: {
  owner: ScheduleReviewSnapshot["owner"];
  role: ScheduleReviewSnapshot["role"];
  tokenVersion: number;
  sourceStatusToken: string;
  timeZone: string;
  range: ScheduleReviewSnapshot["range"];
  coverage: ScheduleReviewSnapshot["coverage"];
  events: Pick<ScheduleReviewEvent, "id" | "sourceToken">[];
}): string {
  if (
    !/^[a-f0-9]{64}$/.test(input.sourceStatusToken) ||
    !Number.isInteger(input.tokenVersion) ||
    input.tokenVersion < 0 ||
    input.events.length > 500 ||
    new Set(input.events.map((event) => event.id)).size !==
      input.events.length ||
    input.events.some(
      (event) =>
        !id.safeParse(event.id).success ||
        !/^[a-f0-9]{64}$/.test(event.sourceToken),
    )
  )
    throw new ScheduleReviewError("UNAVAILABLE");
  const coverage = input.coverage;
  return createHash("sha256")
    .update(
      JSON.stringify([
        SCHEDULE_REVIEW_PROTOCOL,
        "snapshot",
        input.owner.userId,
        input.owner.familyId,
        input.role,
        input.tokenVersion,
        input.sourceStatusToken,
        input.timeZone,
        input.range.start,
        input.range.end,
        coverage.complete,
        coverage.recurrence,
        coverage.sourcesUnavailable,
        coverage.capped,
        input.events
          .map((event) => [event.id, event.sourceToken])
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
      ]),
    )
    .digest("hex");
}
