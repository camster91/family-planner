"use client";
import { RoutineOriginEntry } from "@/components/chores/RoutineOriginEntry";
import { PreparationEntry } from "@/components/calendar/preparation/PreparationEntry";
import { cn } from "@/lib/utils";
import { profileChorePauseMessage } from "@/i18n/profile-setup";
import {
  isProfileOnlyChore,
  isPausedProfileChore,
  routineLabel,
} from "./helpers";
import type { ChoresView } from "./view";

type Props = Pick<
  ChoresView,
  | "localChores"
  | "verificationBusyIds"
  | "verificationDialog"
  | "overviewText"
  | "preparationBacklinks"
  | "routineOrigins"
  | "profileText"
  | "verificationText"
  | "choreOwnerName"
  | "forChosenPerson"
  | "handleCheckChore"
>;

/** Parent-only: chores marked done and waiting for a check. */
export function ChoresToCheckSection({
  localChores,
  verificationBusyIds,
  verificationDialog,
  overviewText,
  preparationBacklinks,
  routineOrigins,
  profileText,
  verificationText,
  choreOwnerName,
  forChosenPerson,
  handleCheckChore,
}: Props) {
  // Every chore marked done and not yet checked (the same count the
  // home's "N chores to check" link uses), photo or not.
  const pendingVerification = localChores.filter(
    (c) => c.status === "completed" && forChosenPerson(c),
  );
  if (pendingVerification.length === 0) return null;
  return (
    <section>
      <p className="section-header">{overviewText("toCheck")}</p>
      <div className="list-inset">
        {pendingVerification.map((chore, i) => {
          const profileUnavailable =
            isProfileOnlyChore(chore) &&
            chore.subject?.kind !== "profile";
          const profilePaused = isPausedProfileChore(chore);
          const ownerLabel = profileUnavailable
            ? profileText("profileTargetRefresh")
            : choreOwnerName(chore)
              ? overviewText("assignedTo", {
                  name: choreOwnerName(chore) ?? "",
                })
              : null;
          return (
            <div
              key={chore.id}
              className={cn(
                "px-4 py-3 flex items-center gap-3",
                "border-b border-[var(--surface-separator)] last:border-b-0",
              )}
            >
              {chore.photo_url && (
                <div className="w-10 h-10 rounded-[var(--radius-md)] overflow-hidden bg-[var(--surface-fill)] shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={chore.photo_url}
                    alt=""
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-body text-label-primary [overflow-wrap:anywhere]">
                  {chore.title}
                </p>
                <p className="text-footnote text-label-secondary">
                  {[
                    ownerLabel,
                    routineLabel(chore, overviewText),
                    profilePaused
                      ? profileText(
                          profileChorePauseMessage(
                            chore.actionAvailability,
                          ),
                        )
                      : verificationText(
                          "waitingForCheck",
                          undefined,
                        ),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {preparationBacklinks[chore.id] && (
                  <PreparationEntry
                    eventId={preparationBacklinks[chore.id]}
                    backlink
                  />
                )}
                {routineOrigins[chore.id] && (
                  <RoutineOriginEntry
                    origin={routineOrigins[chore.id]}
                  />
                )}
              </div>
              {!profileUnavailable &&
                !profilePaused &&
                (() => {
                  const verificationBusy = verificationBusyIds.has(
                    chore.id,
                  );
                  const verificationDialogOpen =
                    verificationDialog?.choreId === chore.id;
                  const actionsDisabled =
                    verificationBusy || verificationDialogOpen;
                  return (
                    <div
                      className="flex gap-2 shrink-0"
                      aria-busy={verificationBusy || undefined}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          handleCheckChore(chore.id, "approve")
                        }
                        aria-label={verificationText(
                          "verifyAriaLabel",
                          {
                            title: chore.title,
                          },
                        )}
                        disabled={actionsDisabled}
                        className="btn-filled text-sm py-1.5 px-3 min-h-[44px] disabled:opacity-40"
                      >
                        {verificationBusy
                          ? verificationText("verifying", undefined)
                          : verificationText("verify", undefined)}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleCheckChore(chore.id, "reject")
                        }
                        aria-label={verificationText(
                          "sendBackAriaLabel",
                          { title: chore.title },
                        )}
                        disabled={actionsDisabled}
                        className="btn-destructive text-sm py-1.5 px-3 min-h-[44px] disabled:opacity-40"
                      >
                        {verificationText("sendBack", undefined)}
                      </button>
                    </div>
                  );
                })()}
            </div>
          );
        })}
      </div>
    </section>
  );
}
