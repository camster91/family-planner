import {
  type MemberProtocol,
} from "@/lib/member-subject-contract";
import {
  type RoutineStackMemberProjection,
  RoutineStackValidationError,
} from "@/lib/routine-stack";
const REPEATING_FREQUENCIES = new Set(["daily", "weekly", "monthly"]);
const PROFILE_SUBJECT_HISTORY_STATUSES = new Set([
  "completed",
  "check-pending",
  "verified",
  "approved",
]);

export interface RoutineStackActor {
  familyId: string;
  userId: string;
  role: string;
  memberProtocol?: MemberProtocol;
}

type RoutineStackAssignee = {
  assigned_to: string | null;
  assigned_member_id?: string;
};

export interface RoutineStackMutationOptions {
  /** IdempotencyRecord created by the route transaction; this coordinator locks it. */
  recordId?: string | null;
  /** Testable seam; production defaults to the canonical account/member check. */
  resolveAssignee?: (
    tx: unknown,
    familyId: string,
    userId: string,
  ) => Promise<RoutineStackAssignee | null>;
  /** Route-owned capability check; direct callers remain account-only by default. */
  profileAssignmentAllowed?: boolean;
  memberDictionary?: readonly RoutineStackMemberProjection[];
}

export interface RoutineStackMutationResult {
  status: number;
  body: unknown;
  replayed?: boolean;
}

class RoutineStackMutationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RoutineStackMutationError";
    this.status = status;
    this.code = code;
  }
}

export { RoutineStackMutationError, RoutineStackValidationError };
