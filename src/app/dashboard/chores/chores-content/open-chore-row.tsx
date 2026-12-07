"use client";
import { OwnPreparationNote } from "@/components/calendar/preparation/OwnPreparationNote";
import { RoutineOriginEntry } from "@/components/chores/RoutineOriginEntry";
import { PreparationEntry } from "@/components/calendar/preparation/PreparationEntry";
import { ResponsibilityButton } from "@/components/responsibility/ResponsibilityProvider";
import { CheckSquare, Flame } from "lucide-react";
import { RoutineIcon } from "@/components/chores/RoutineIcon";
import { CheckboxRow } from "@/components/ui/checkbox-row";
import { Glyph } from "@/components/ui/glyph";
import { LongPressRow } from "@/components/ui/long-press-row";
import { cn } from "@/lib/utils";
import { profileChorePauseMessage } from "@/i18n/profile-setup";
import { formatRelativeDueDate, toDateOnlyLocal, toDateOnlyUTC } from "@/lib/dates";
import { isOverdueChore } from "@/lib/chore-today";
import { PersonAvatar } from "@/components/ui/person-chip";
import { firstName } from "@/lib/person-display";
import {
  isActiveRepeatingChore,
  isProfileOnlyChore,
  isPausedProfileChore,
  routineLabel,
} from "./helpers";
import type { ChoresView } from "./view";

// One open chore row with its action sheet. Rebuilt on every render, as the
// inline function it replaces was.
export function createOpenChoreRenderer(
  ctx: Pick<ChoresView, "userRole" | "completionBusyIds" | "setReassignTarget" | "overviewText" | "preparationBacklinks" | "routineOrigins" | "ownPreparationContext" | "profileText" | "message" | "gamification" | "router" | "displayLocale" | "chorePerson" | "choreOwnerName" | "handleCompleteChore" | "handleSnoozeChore" | "openDeleteDialog" | "now" | "todayChores">,
) {
  const {
    userRole,
    completionBusyIds,
    setReassignTarget,
    overviewText,
    preparationBacklinks,
    routineOrigins,
    ownPreparationContext,
    profileText,
    message,
    gamification,
    router,
    displayLocale,
    chorePerson,
    choreOwnerName,
    handleCompleteChore,
    handleSnoozeChore,
    openDeleteDialog,
    now,
    todayChores,
  } = ctx;
  const renderOpenChore = (chore: (typeof todayChores)[number], i: number) => {
    if (!now) return null;
    const profileOnly = isProfileOnlyChore(chore);
    const profilePaused = isPausedProfileChore(chore);
    const profileUnavailable = profileOnly && chore.subject?.kind !== "profile";
    const ownerLabel = profileUnavailable
      ? profileText("profileTargetRefresh")
      : choreOwnerName(chore);
    const person = profileUnavailable ? null : chorePerson(chore);
    const actions = [
      chore.recurrence_id
        ? {
            // Moving an occurrence onto an already-expanded date violates
            // the series' (recurrence_id, due_date) key. Until a proper
            // exception model exists, explain why this action is unavailable
            // instead of sending a request that can fail or corrupt the series.
            label: overviewText("snoozeUnavailable"),
            onClick: () => undefined,
            disabled: true,
          }
        : {
            label: overviewText("snooze"),
            onClick: () => handleSnoozeChore(chore.id, chore.due_date),
          },
      {
        label: overviewText("edit"),
        onClick: () => router.push(`/dashboard/chores/edit?id=${chore.id}`),
      },
      ...(userRole === "parent" && isActiveRepeatingChore(chore)
        ? [
            {
              label: message("stopRepeating"),
              onClick: () =>
                router.push(
                  `/dashboard/chores/edit?id=${encodeURIComponent(chore.id)}&stop=1`,
                ),
            },
          ]
        : []),
      {
        label: overviewText("reassign"),
        // The action sheet hands focus back to its trigger on a
        // 0 ms timer; open the dialog after that, so the dialog
        // takes focus (and returns it to the trigger on close).
        onClick: () => window.setTimeout(() => setReassignTarget(chore.id), 0),
      },
      {
        label: overviewText("markComplete"),
        onClick: () => handleCompleteChore(chore.id),
      },
      {
        label: message("deleteOccurrence"),
        onClick: () => openDeleteDialog(chore.id),
        destructive: true,
      },
    ] as const;
    // Profile-only chores are readable on the parent board, but protocol 2 is
    // intentionally off. Do not expose legacy controls that can only return
    // MEMBER_PROTOCOL_UNAVAILABLE; paired-device actions arrive with that
    // protocol in a later vertical slice.
    const row = (
      <div>
        <CheckboxRow
          checked={false}
          disabled={profileOnly || profilePaused || completionBusyIds.has(chore.id)}
          toggleArea="control"
          onChange={() => handleCompleteChore(chore.id)}
          title={chore.title}
          subtitle={[
            ownerLabel,
            isOverdueChore(
              toDateOnlyUTC(chore.due_date),
              chore.status,
              toDateOnlyLocal(now),
            )
              ? overviewText("overdueSince", {
                  date: formatRelativeDueDate(chore.due_date, now, displayLocale, {
                    today: overviewText("today"),
                    tomorrow: overviewText("tomorrow"),
                  }),
                })
              : formatRelativeDueDate(chore.due_date, now, displayLocale, {
                  today: overviewText("today"),
                  tomorrow: overviewText("tomorrow"),
                }),
            profilePaused
              ? profileText(profileChorePauseMessage(chore.actionAvailability))
              : null,
            routineLabel(chore, overviewText),
            chore.rotation_next_name
              ? overviewText("rotationNext", {
                  name: firstName(chore.rotation_next_name),
                })
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          glyph={
            // Who it is for, as a face on the left: the person's initial on
            // their colour (their first name is printed in the line below).
            // A picture routine keeps its picture.
            !chore.icon && person ? (
              <PersonAvatar
                name={ownerLabel ?? person.name}
                color={person.color}
                size="md"
              />
            ) : (
              <Glyph color="chore" size="sm">
                {chore.icon ? (
                  <RoutineIcon icon={chore.icon} className="w-4 h-4 text-white" />
                ) : (
                  <CheckSquare className="w-4 h-4 text-white" />
                )}
              </Glyph>
            )
          }
          meta={
            gamification && (chore.points > 0 || (chore.streak ?? 0) >= 3) ? (
              <span className="flex items-center gap-1">
                {chore.points > 0 && (
                  <span className="text-footnote text-label-tertiary">
                    +{chore.points}
                  </span>
                )}
                {(chore.streak ?? 0) >= 3 && (
                  <span
                    className="flex items-center text-warning-text"
                    title={overviewText("dayStreak", {
                      count: chore.streak ?? 0,
                    })}
                  >
                    <Flame className="w-3 h-3 fill-brand-mustard" />
                    <span className="text-footnote">{chore.streak}</span>
                  </span>
                )}
              </span>
            ) : undefined
          }
          className={cn("pr-3", i === todayChores.length - 1 && "border-b-0")}
        />
        <ResponsibilityButton target={{ kind: "chore", id: chore.id }} />
        {userRole !== "parent" && ownPreparationContext[chore.id] && (
          <OwnPreparationNote
            title={ownPreparationContext[chore.id].eventTitle}
          />
        )}
        {userRole === "parent" && preparationBacklinks[chore.id] && (
          <PreparationEntry eventId={preparationBacklinks[chore.id]} backlink />
        )}
        {userRole === "parent" && routineOrigins[chore.id] && (
          <RoutineOriginEntry origin={routineOrigins[chore.id]} />
        )}
      </div>
    );
    if (profileOnly) return <div key={chore.id}>{row}</div>;
    // A visible "⋯" opens the actions (they used to be long-press only), and
    // only the check itself completes the chore, so tapping the name to edit
    // it does not tick it off.
    return (
      <LongPressRow
        key={chore.id}
        itemName={`“${chore.title}”`}
        showMenuButton
        actions={[...actions]}
      >
        {row}
      </LongPressRow>
    );
  };
  return renderOpenChore;
}
