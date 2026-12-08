import type { RoutineOccurrencePolicy } from "@/lib/routine-occurrence-policy";
import type { Prisma } from "@prisma/client";
import {
  isProfileAgeAllowed,
  profileRoleSchema,
} from "@/lib/member-subject-contract";
import {
  isProfileChoreEnabled,
  isProfileChoreRecurrenceSupported,
  PROFILE_CHORE_ENABLE_ENV,
  PROFILE_CHORE_ROLLBACK_READY_ENV,
} from "@/lib/profile-chore-gates";

export {
  isProfileChoreEnabled,
  isProfileChoreRecurrenceSupported,
  PROFILE_CHORE_ENABLE_ENV,
  PROFILE_CHORE_ROLLBACK_READY_ENV,
  PROFILE_CHORE_RECURRENCE_ENABLE_ENV,
} from "@/lib/profile-chore-gates";
export const PROFILE_CHORE_UNSUPPORTED_CODE =
  "MEMBER_PROTOCOL_UNAVAILABLE" as const;

import type { ProfileChoreCreateInput } from "@/lib/profile-chore-create-contract";
export {
  profileChoreCreateSchema,
  type ProfileChoreCreateInput,
} from "@/lib/profile-chore-create-contract";

export type ProfileChoreErrorCode =
  | "PROFILE_CHORE_UNSUPPORTED"
  | "PROFILE_TARGET_INVALID"
  | "PROFILE_TARGET_UNAVAILABLE"
  | "PROFILE_TARGET_CONFLICT";

export class ProfileChoreError extends Error {
  constructor(public readonly code: ProfileChoreErrorCode) {
    super("The profile chore could not be applied.");
    this.name = "ProfileChoreError";
  }
}

export type ChoreSubjectDTO =
  | { kind: "account"; accountId: string; name: string }
  | {
      kind: "profile";
      memberId: string;
      name: string;
      role: "child" | "teen" | "parent";
    };

export type ProfileChoreDTO = {
  id: string;
  title: string;
  description: string | null;
  due_date: Date;
  status: string;
  frequency: string;
  weekly_days: number[];
  recurrence_id: string | null;
  is_template: boolean;
  difficulty: string;
  icon: string | null;
  routine: string | null;
  routine_order: number | null;
  subject: ChoreSubjectDTO;
  created_at: Date;
};

type SubjectRow = {
  assigned_to: string | null;
  assigned_member_id: string | null;
  member_subject_erased: boolean;
  assignee?: { id: string; name: string; family_id: string | null } | null;
  assigneeMember?: {
    id: string;
    family_id: string;
    name: string;
    role: string;
    age: number | null;
    archived_at: Date | null;
    erasure_user_id: string | null;
    legacy_mapping: { user_id: string } | null;
    account_link: { user_id: string } | null;
  } | null;
};

export const choreSubjectInclude = {
  assignee: { select: { id: true, name: true, family_id: true } },
  assigneeMember: {
    select: {
      id: true,
      family_id: true,
      name: true,
      role: true,
      age: true,
      archived_at: true,
      erasure_user_id: true,
      legacy_mapping: { select: { user_id: true } },
      account_link: { select: { user_id: true } },
    },
  },
} as const;

export type ChoreWithSubject = Prisma.ChoreGetPayload<{
  include: typeof choreSubjectInclude;
}>;

/**
 * Convert a stored row into the only subject shape safe for a board/API DTO.
 * A profile row is never silently treated as an account row. An archived,
 * unlinked own-household profile remains displayable history only. Action
 * authority must renew active state separately; this helper never grants it.
 */
export function readChoreSubject(
  row: SubjectRow,
  familyId: string,
): ChoreSubjectDTO | null {
  if (row.member_subject_erased) return null;
  if (row.assigned_to !== null) {
    if (!row.assignee || row.assignee.family_id !== familyId) return null;
    if (row.assigned_member_id != null) {
      const member = row.assigneeMember;
      const linkedUsers = member
        ? [member.legacy_mapping?.user_id, member.account_link?.user_id].filter(
            (userId): userId is string => userId !== undefined,
          )
        : [];
      if (
        !member ||
        member.family_id !== familyId ||
        member.erasure_user_id !== null ||
        linkedUsers.length === 0 ||
        linkedUsers.some((userId) => userId !== row.assigned_to)
      )
        return null;
    }
    return {
      kind: "account",
      accountId: row.assignee.id,
      name: row.assignee.name,
    };
  }
  const member = row.assigneeMember;
  if (
    !row.assigned_member_id ||
    !member ||
    member.id !== row.assigned_member_id ||
    member.family_id !== familyId ||
    member.erasure_user_id !== null ||
    member.legacy_mapping !== null ||
    member.account_link !== null ||
    !profileRoleSchema.safeParse(member.role).success ||
    !isProfileAgeAllowed(member.role as "child" | "teen" | "parent", member.age)
  )
    return null;
  return {
    kind: "profile",
    memberId: member.id,
    name: member.name,
    role: member.role as "child" | "teen" | "parent",
  };
}

/**
 * Capability state for actions on a readable profile-only chore.
 *
 * Recurring profile rows can outlive the private recurrence opt-in during a
 * rollback. They remain readable so the household does not lose the child's
 * name or history, but clients must not render controls that will be refused
 * by the action routes. The field is intentionally per-row: one-off profile
 * chores remain actionable while only recurring rows are paused.
 */
export type ProfileChoreActionAvailability =
  | {
      state: "active";
      requiresCompatibleClient: false;
      actions: {
        complete: true;
        undo: true;
        verify: true;
        reject: true;
      };
    }
  | {
      state: "paused";
      reason: "RECURRENCE_CAPABILITY_UNAVAILABLE";
      recovery: "refresh-and-retain-pending";
      requiresCompatibleClient: true;
      actions: {
        complete: false;
        undo: false;
        verify: false;
        reject: false;
      };
    }
  | {
      state: "paused";
      reason: "PROFILE_ARCHIVED";
      recovery: "choose-active-member";
      requiresCompatibleClient: false;
      actions: { complete: false; undo: false; verify: false; reject: false };
    };

type ProfileChoreActionRow = {
  member_subject_erased?: boolean;
  assigneeMember?: { archived_at: Date | null } | null;
  assigned_to: string | null;
  assigned_member_id: string | null;
  frequency?: string | null;
  recurrence_id?: string | null;
};

/**
 * Return the canonical action state for a profile-only row. Account rows and
 * invalid/unreadable profile rows return null so callers cannot accidentally
 * apply profile semantics to an account subject or manufacture a fallback.
 */
export function profileChoreActionAvailability(
  row: ProfileChoreActionRow,
  routinePolicy: RoutineOccurrencePolicy = "legacy",
): ProfileChoreActionAvailability | null {
  if (
    row.assigned_to !== null ||
    row.assigned_member_id === null ||
    row.member_subject_erased === true
  )
    return null;
  if (row.assigneeMember?.archived_at != null)
    return {
      state: "paused",
      reason: "PROFILE_ARCHIVED",
      recovery: "choose-active-member",
      requiresCompatibleClient: false,
      actions: { complete: false, undo: false, verify: false, reject: false },
    };

  const recurring =
    (row.recurrence_id !== null && row.recurrence_id !== undefined) ||
    (row.frequency !== undefined &&
      row.frequency !== null &&
      row.frequency !== "once");
  if (
    routinePolicy === "scheduled-once" ||
    !recurring ||
    isProfileChoreRecurrenceSupported()
  ) {
    return {
      state: "active",
      requiresCompatibleClient: false,
      actions: { complete: true, undo: true, verify: true, reject: true },
    };
  }
  return {
    state: "paused",
    reason: "RECURRENCE_CAPABILITY_UNAVAILABLE",
    recovery: "refresh-and-retain-pending",
    requiresCompatibleClient: true,
    actions: { complete: false, undo: false, verify: false, reject: false },
  };
}

export function profileChoreProtocolRefusal() {
  return {
    code: "MEMBER_PROTOCOL_UNAVAILABLE" as const,
    recovery: "refresh-and-retain-pending" as const,
    requiredProtocol: 2 as const,
    receivedProtocol: 1 as const,
  };
}

/** Legacy person routes cannot infer a User from a profile-only subject. */
export function profileChoreLegacyWriteRefusal() {
  return {
    error: PROFILE_CHORE_UNSUPPORTED_CODE,
    ...profileChoreProtocolRefusal(),
  };
}

export function requestedMemberProtocol(request: { headers: Headers }): 1 | 2 {
  return request.headers.get("X-Member-Protocol") === "2" ? 2 : 1;
}

export function profileChoreReadRefusal(request: {
  headers: Headers;
}): { status: 409; body: Record<string, unknown> } | null {
  if (isProfileChoreEnabled() && requestedMemberProtocol(request) === 2)
    return null;
  return { status: 409, body: profileChoreLegacyWriteRefusal() };
}
