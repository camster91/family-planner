import {
  routineStepSeriesConfig
} from "@/lib/routine-schedule";
type Change =
  | { kind: "erase"; userId: string; memberIds: readonly string[] }
  | { kind: "link"; userId: string; memberId: string }
  | { kind: "invalidate"; userId?: string; memberIds: readonly string[] };
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
/** Pure exact-subject rewrite; display labels never establish identity. */
export function rewriteRoutineFutureSubject(
  raw: unknown,
  change: Change,
): { value: unknown; stackId: string | null } | null {
  const parsed = routineStepSeriesConfig.safeParse(raw);
  if (change.kind === "link") {
    if (!parsed.success) return null;
    const subject = parsed.data.content.subject;
    const sameProfile =
      subject.kind === "profile" && subject.member_id === change.memberId;
    const sameUnmappedAccount =
      subject.kind === "account" &&
      subject.user_id === change.userId &&
      subject.member_id === null;
    if (!sameProfile && !sameUnmappedAccount) return null;
    return {
      value: routineStepSeriesConfig.parse({
        ...parsed.data,
        revision: Math.min(2147483647, parsed.data.revision + 1),
        content: {
          ...parsed.data.content,
          subject: {
            kind: "account",
            user_id: change.userId,
            member_id: change.memberId,
          },
        },
      }),
      stackId: parsed.data.stack_id,
    };
  }
  if (change.kind === "invalidate") {
    if (!parsed.success) return null; // Unsupported metadata already refuses fresh edits.
    const subject = parsed.data.content.subject;
    const matches =
      (subject.kind === "account" &&
        !!change.userId &&
        subject.user_id === change.userId) ||
      (subject.kind !== "erased" &&
        subject.member_id !== null &&
        change.memberIds.includes(subject.member_id));
    return matches
      ? {
          value: routineStepSeriesConfig.parse({
            ...parsed.data,
            revision: Math.min(2147483647, parsed.data.revision + 1),
          }),
          stackId: parsed.data.stack_id,
        }
      : null;
  }
  // Redact the known identifying slot even if an unknown future protocol holds
  // the row. Never adopt/normalize that unknown definition into a supported one.
  const object = record(raw),
    content = record(object?.content),
    subject = record(content?.subject);
  if (
    !object ||
    !content ||
    !subject ||
    !(
      (typeof subject.user_id === "string" &&
        subject.user_id === change.userId) ||
      (typeof subject.member_id === "string" &&
        change.memberIds.includes(subject.member_id))
    )
  )
    return null;
  const revision = parsed.success
    ? parsed.data.revision
    : typeof object.revision === "number" &&
        Number.isInteger(object.revision) &&
        object.revision > 0
      ? object.revision
      : 1;
  const value = {
    ...(parsed.success ? parsed.data : object),
    revision: Math.min(2147483647, revision + 1),
    content: {
      ...(parsed.success ? parsed.data.content : content),
      subject: { kind: "erased" },
    },
  };
  return {
    value: parsed.success ? routineStepSeriesConfig.parse(value) : value,
    stackId: typeof object.stack_id === "string" ? object.stack_id : null,
  };
}
