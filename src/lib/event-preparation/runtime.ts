/** Person-parent preparation source. Never authenticate a profile/device as a
 * person. The D1 loader (src/lib/cloudflare/preparation-source.ts) collects
 * the bounded rows; this module projects them into the domain source. */
import { normalizeFeatures, isFeatureEnabled } from "@/lib/features";
import {
  isProfileAgeAllowed,
  profileRoleSchema,
} from "@/lib/member-subject-contract";
import {
  readChoreSubject,
  profileChoreActionAvailability,
  isProfileChoreEnabled,
} from "@/lib/chore-profile";
import {
  routineOccurrencePolicy,
  type RoutineOccurrenceSnapshot,
} from "@/lib/routine-occurrence-policy";
import { scheduleEventToken } from "@/lib/calendar-planning/schedule-source";
import {
  preparationStepContent,
  type PreparationContext,
  type PreparationTask,
} from "./contract";
import type { PreparationReadScope } from "./read-contract";
import { eventPreparationWritingEnabled } from "./owner";
import {
  preparationStateToken,
  type PreparationState,
} from "./state-store";
import { preparationScopeToken } from "./scope";
import { preparationTaskToken, preparationRoutineToken } from "./source";
import { createHash } from "node:crypto";
export type PreparationActor = {
  userId: string;
  familyId: string;
  tokenVersion: number;
};
export type PreparationUserRow = {
  id: string;
  family_id: string | null;
  name: string;
  role: string;
  token_version: number;
  created_at: Date;
};
export type PreparationChoreRow = RoutineOccurrenceSnapshot & {
  family_id: string;
  title: string;
  description: string | null;
  points: number;
  assigned_to: string | null;
  assigned_member_id: string | null;
  frequency: string;
  is_template: boolean;
  difficulty: string;
  icon: string | null;
  routine_order: number | null;
  routine_duration_minutes: number | null;
  routine_stack_id: string | null;
  generation: string;
  epoch: number;
  preparation_epoch: number;
  no_series_config: boolean;
  root_generation: string | null;
  root_epoch: number | null;
};
const text = (value: string, max = 200) =>
  Array.from(value.normalize("NFC")).slice(0, max).join("");
export type PreparationProfileRow = {
  id: string;
  family_id: string;
  name: string;
  role: string;
  age: number | null;
  revision: number;
  created_at: Date;
  archived_at: Date | null;
  erasure_user_id: string | null;
  legacy_mapping: { user_id: string } | null;
  account_link: { user_id: string } | null;
};
export type PreparationEventRow = {
  id: string;
  family_id: string;
  title: string;
  start_time: Date;
  end_time: Date;
  generation: string;
  epoch: number;
  preparation_epoch: number;
  recurrence: unknown;
};
export type PreparationStackRow = {
  id: string;
  label: string;
  version: number;
  fingerprint: string;
};
/** Deterministic domain projection used by the D1 loader
 * (src/lib/cloudflare/preparation-source.ts).
 * Acquisition/authorization and commit-time source checks belong to the caller.
 */
export function buildPreparationSource({
  actor,
  scope,
  selectedIds,
  initialRoutineIds,
  users,
  profiles,
  rows,
  stacks,
  event,
  state,
  attached,
  features,
}: {
  actor: PreparationActor;
  scope: PreparationReadScope;
  selectedIds: string[];
  initialRoutineIds: { id: string }[];
  users: PreparationUserRow[];
  profiles: PreparationProfileRow[];
  rows: PreparationChoreRow[];
  stacks: PreparationStackRow[];
  event: PreparationEventRow;
  state: PreparationState | null;
  attached: { chore_id: string; event_id: string }[];
  features: ReturnType<typeof normalizeFeatures>;
}) {
  const eligibleUsers = users.filter((user) =>
    ["parent", "teen", "child"].includes(user.role),
  );
  const profileGate = scope.memberProtocol === 2 && isProfileChoreEnabled();
  const eligibleProfiles = profileGate
    ? profiles.filter((profile) => {
        const role = profileRoleSchema.safeParse(profile.role);
        return (
          profile.archived_at === null &&
          profile.erasure_user_id === null &&
          profile.legacy_mapping === null &&
          profile.account_link === null &&
          role.success &&
          isProfileAgeAllowed(role.data, profile.age)
        );
      })
    : [];
  const eligibleSubjects: PreparationContext["eligibleSubjects"] = [
    ...eligibleUsers.map((user) => ({
      kind: "account" as const,
      accountId: user.id,
    })),
    ...eligibleProfiles.map((profile) => ({
      kind: "profile" as const,
      memberId: profile.id,
    })),
  ];
  const taskRows = rows.filter((row) => selectedIds.includes(row.id));
  const details = taskRows.map((row) => {
    const withSubjects = {
      ...row,
      assignee: users.find((user) => user.id === row.assigned_to) ?? null,
      assigneeMember:
        profiles.find((profile) => profile.id === row.assigned_member_id) ??
        null,
    };
    const currentSubject = readChoreSubject(withSubjects, actor.familyId);
    const subject =
      currentSubject?.kind === "account"
        ? { kind: "account" as const, accountId: currentSubject.accountId }
        : currentSubject?.kind === "profile" && profileGate
          ? { kind: "profile" as const, memberId: currentSubject.memberId }
          : null;
    const policy = routineOccurrencePolicy(row);
    const validStatus = [
      "pending",
      "in_progress",
      "overdue",
      "completed",
      "verified",
    ].includes(row.status);
    const available =
      !!subject &&
      eligibleSubjects.some((eligible) =>
        eligible.kind === "account"
          ? subject.kind === "account" &&
            eligible.accountId === subject.accountId
          : subject.kind === "profile" &&
            eligible.memberId === subject.memberId,
      ) &&
      validStatus &&
      !row.is_template &&
      !["inactive", "unsupported"].includes(policy) &&
      profileChoreActionAvailability(withSubjects, policy)?.state !==
        "paused" &&
      (!row.routine_stack_id ||
        stacks.some((stack) => stack.id === row.routine_stack_id));
    const task: PreparationTask = {
      id: row.id,
      sourceToken: preparationTaskToken(actor.familyId, row.id, {
        generation: row.generation,
        epoch: row.epoch,
        preparationEpoch: row.preparation_epoch,
        recurrence_id: row.recurrence_id,
        root_generation: row.root_generation,
        root_epoch: row.root_epoch,
      }),
      dueDay: row.due_date.toISOString().slice(0, 10),
      subject,
      status: validStatus
        ? (row.status as PreparationTask["status"])
        : "pending",
      attachedEventId:
        attached.find((link) => link.chore_id === row.id)?.event_id ?? null,
      linkable: available,
      dateEditable:
        available &&
        row.frequency === "once" &&
        row.recurrence_id === null &&
        row.no_series_config &&
        row.due_date.toISOString() ===
          `${row.due_date.toISOString().slice(0, 10)}T00:00:00.000Z` &&
        row.routine_stack_id === null &&
        row.successor_id === null &&
        ["pending", "overdue"].includes(row.status) &&
        row.photo_url === null &&
        !row.photo_verified &&
        row.verified_at === null &&
        row.verified_notes === null &&
        row.completed_at === null,
    };
    // Unavailable subjects do not expose old private task text in this view.
    return {
      task,
      title: available ? text(row.title) : null,
      description:
        available && row.description ? text(row.description, 1000) : null,
      subjectName: available ? text(currentSubject!.name) : null,
      row,
    };
  });
  const sourceStack = scope.routine
    ? stacks.find((stack) => stack.id === scope.routine!.stackId)
    : null;
  const routineSteps = initialRoutineIds
    .map((item) => details.find((detail) => detail.task.id === item.id))
    .filter((detail): detail is (typeof details)[number] => !!detail);
  const copiedSteps = routineSteps.map((detail) => {
    const content = preparationStepContent.safeParse({
      title: detail.row.title,
      description: detail.row.description,
      subject: detail.task.subject,
      points: detail.row.points,
      difficulty: detail.row.difficulty,
      icon: detail.row.icon,
      durationMinutes: detail.row.routine_duration_minutes,
    });
    return {
      id: detail.task.id,
      sourceToken: detail.task.sourceToken,
      copyable: detail.task.linkable && content.success,
      content: detail.task.linkable && content.success ? content.data : null,
    };
  });
  const routine =
    scope.routine && sourceStack
      ? {
          id: sourceStack.id,
          sourceToken: preparationRoutineToken({
            familyId: actor.familyId,
            stackId: sourceStack.id,
            version: sourceStack.version,
            fingerprint: sourceStack.fingerprint,
            occurrenceDay: scope.routine.occurrenceDay,
            complete:
              routineSteps.length === initialRoutineIds.length &&
              routineSteps.length > 0,
            steps: copiedSteps.map(({ id, sourceToken, copyable }) => ({
              id,
              sourceToken,
              copyable,
            })),
          }),
          occurrenceDay: scope.routine.occurrenceDay,
          complete:
            routineSteps.length === initialRoutineIds.length &&
            routineSteps.length > 0,
          steps: copiedSteps,
        }
      : null;
  const context: PreparationContext = {
    actor: {
      kind: "person",
      userId: actor.userId,
      familyId: actor.familyId,
      role: "parent",
      memberProtocol: scope.memberProtocol,
    },
    event: {
      id: event.id,
      familyId: actor.familyId,
      sourceToken: scheduleEventToken(actor.familyId, event),
      start: event.start_time.toISOString(),
      end: event.end_time.toISOString(),
      active: event.recurrence === null,
    },
    timeZone: scope.timeZone,
    viewToken: "",
    writesEnabled: eventPreparationWritingEnabled(),
    pointsEnabled: isFeatureEnabled(features, "gamification"),
    profileWritesEnabled: profileGate,
    complete: taskRows.length === selectedIds.length,
    current: state
      ? {
          reviewedEventSourceToken: state.reviewedEventSourceToken,
          links: state.links.map((link) => ({
            choreId: link.choreId,
            cue: link.cue,
          })),
        }
      : null,
    eligibleSubjects,
    tasks: details.map((detail) => detail.task),
    routine,
  };
  const token = preparationScopeToken(context, {
    eventGeneration: event.generation,
    eventEpoch: event.epoch,
    preparationEpoch: event.preparation_epoch,
    plan: state ? { id: state.id, revision: state.revision } : null,
  });
  // Extra internal continuity binds exact link-row IDs and normalized selection;
  // no client can substitute an arbitrary viewToken as server authority.
  context.viewToken = createHash("sha256")
    .update(
      JSON.stringify([
        token,
        preparationStateToken(state),
        users.map((user) => [
          user.id,
          user.role,
          user.token_version,
          user.name,
          user.created_at.toISOString(),
        ]),
        profiles
          .map((profile) => [
            profile.id,
            profile.revision,
            profile.created_at.toISOString(),
            profile.name,
            profile.role,
            profile.age,
            profile.archived_at?.toISOString() ?? null,
            profile.erasure_user_id,
            profile.legacy_mapping?.user_id ?? null,
            profile.account_link?.user_id ?? null,
          ])
          .sort((a, b) =>
            String(a[0]) < String(b[0])
              ? -1
              : String(a[0]) > String(b[0])
                ? 1
                : 0,
          ),
      ]),
    )
    .digest("hex");
  return {
    context,
    state,
    scope,
    eventTitle: text(event.title, 240),
    tasks: details.map(({ row, ...detail }) => detail),
    routineLabel: sourceStack ? text(sourceStack.label, 40) : null,
    subjects: eligibleSubjects.map((subject) => ({
      subject,
      name: text(
        subject.kind === "account"
          ? users.find((user) => user.id === subject.accountId)!.name
          : profiles.find((profile) => profile.id === subject.memberId)!.name,
      ),
    })),
  };
}
export type PreparedEventPreparation = ReturnType<typeof buildPreparationSource>;
