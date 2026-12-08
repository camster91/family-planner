import type { ChoreCheckOwner } from "@/lib/chore-check-command-shared";
import type { ChoreNotificationFocus as NotificationFocus } from "@/lib/chore-notification-focus";
import type { PreparationBacklinks } from "@/lib/event-preparation/discovery";
import { useChoreOverviewText } from "@/i18n/chore-overview";
import type { Chore } from "@/types";
import { type PersonOption } from "@/lib/person-display";
import type { ChoreSubjectDTO, ProfileChoreActionAvailability } from "@/lib/chore-profile";

// Pure helpers and the shared props type for the chores board.

export type FilterMode = "today" | "week" | "all";

export function isActiveRepeatingChore(chore: Chore): boolean {
  const frequency = chore.recurrence_frequency ?? chore.frequency;
  return Boolean(chore.recurrence_id && frequency && frequency !== "once");
}

export interface ChoresContentProps {
  requestedRoutineView?: boolean;
  ownedCheck?: { owner: ChoreCheckOwner | null };
  notificationFocus?: { target: NotificationFocus | null };
  preparationBacklinks?: PreparationBacklinks;
  preparationContextEnabled?: boolean;
  chores: (Chore & {
    assignee: { name: string } | null;
    creator: { name: string } | null;
    /** Safe profile subject returned by the chores API for email-free members. */
    subject?: ChoreSubjectDTO;
    /** Per-row compatibility state for profile-only actions. */
    actionAvailability?: ProfileChoreActionAvailability;
    streak?: number;
  })[];
  familyMembers: { id: string; name: string; role: string; age?: number }[];
  currentUserId: string;
  userRole: string;
  familyId?: string;
  routineSchedulesEnabled?: boolean;
  /** `GET /api/chores` cursor for older verified chores not loaded yet (O-19), or null when all are here. */
  historyCursor?: string | null;
  /** Household people with their colours, for person avatars and the "Everyone · Mia" filter. */
  people?: PersonOption[];
}

export const NO_PEOPLE: PersonOption[] = [];

export type BoardChore = ChoresContentProps["chores"][number];

/**
 * Keep the durable subject discriminator authoritative even when the profile
 * is no longer readable. An absent `subject` means the profile is unavailable,
 * not that the row can be treated as an unassigned account chore.
 */
export function isProfileOnlyChore(
  chore: Pick<
    BoardChore,
    "assigned_to" | "assigned_member_id" | "member_subject_erased"
  >,
) {
  return (
    chore.assigned_to === null &&
    (chore.assigned_member_id != null || chore.member_subject_erased === true)
  );
}

export function subjectName(chore: Pick<BoardChore, "assignee" | "subject">) {
  return chore.subject?.name ?? chore.assignee?.name ?? null;
}

export function isPausedProfileChore(
  chore: Pick<BoardChore, "subject" | "actionAvailability">,
) {
  return (
    chore.subject?.kind === "profile" &&
    chore.actionAvailability?.state === "paused"
  );
}

/** "Morning, step 2" for a chore in a picture routine (#272), else null. */
export function routineLabel(
  chore: {
    routine?: string | null;
    routine_order?: number | null;
  },
  text: ReturnType<typeof useChoreOverviewText>,
): string | null {
  if (!chore.routine) return null;
  return chore.routine_order
    ? text("routineStep", {
        routine: chore.routine,
        order: chore.routine_order,
      })
    : chore.routine;
}

export function choresSubtitle(
  open: number,
  toCheck: number,
  text: ReturnType<typeof useChoreOverviewText>,
): string {
  const parts = [text("openCount", { count: open })];
  if (toCheck > 0) parts.push(text("checkCount", { count: toCheck }));
  return parts.join(" · ");
}
