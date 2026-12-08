"use client";
import { OwnPreparationNote } from "@/components/calendar/preparation/OwnPreparationNote";
import { RoutineOriginEntry } from "@/components/chores/RoutineOriginEntry";
import { PreparationEntry } from "@/components/calendar/preparation/PreparationEntry";
import { CheckSquare, ChevronDown } from "lucide-react";
import { ListRow } from "@/components/ui/list-row";
import { cn } from "@/lib/utils";
import { formatDateOnly } from "@/lib/dates";
import type { ChoresView } from "./view";

type Props = Pick<
  ChoresView,
  | "userRole"
  | "filter"
  | "doneCollapsed"
  | "setDoneCollapsed"
  | "nextCursor"
  | "loadingMore"
  | "loadMoreError"
  | "overviewText"
  | "preparationBacklinks"
  | "routineOrigins"
  | "ownPreparationContext"
  | "gamification"
  | "displayLocale"
  | "handleLoadMore"
  | "doneChores"
>;

/** Done chores, collapsed by default, with older history paging. */
export function DoneChoresSection({
  userRole,
  filter,
  doneCollapsed,
  setDoneCollapsed,
  nextCursor,
  loadingMore,
  loadMoreError,
  overviewText,
  preparationBacklinks,
  routineOrigins,
  ownPreparationContext,
  gamification,
  displayLocale,
  handleLoadMore,
  doneChores,
}: Props) {
  return (
    <section>
      <button
        type="button"
        onClick={() => setDoneCollapsed(!doneCollapsed)}
        aria-expanded={!doneCollapsed}
        className="section-header w-full text-left flex items-center justify-between pr-4"
      >
        <span>{overviewText("done")}</span>
        <span className="flex items-center gap-1 text-label-tertiary text-xs">
          {doneChores.length}
          {filter === "all" && nextCursor ? "+" : ""}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "w-4 h-4 transition-transform",
              !doneCollapsed && "rotate-180",
            )}
          />
        </span>
      </button>
      {!doneCollapsed && (
        <div className="list-inset">
          {doneChores.map((chore, i) => (
            <div key={chore.id}>
              <ListRow
                icon={CheckSquare}
                glyphColor="chore"
                title={chore.title}
                subtitle={formatDateOnly(
                  chore.due_date,
                  undefined,
                  displayLocale,
                )}
                showChevron={false}
                trailing={
                  gamification ? (
                    <span className="text-footnote text-label-tertiary">
                      +{chore.points}
                    </span>
                  ) : undefined
                }
                className={cn(
                  i === doneChores.length - 1 && "border-b-0",
                )}
              />
              {userRole !== "parent" &&
                ownPreparationContext[chore.id] && (
                  <div className="px-4 pb-2">
                    <OwnPreparationNote
                      title={ownPreparationContext[chore.id].eventTitle}
                    />
                  </div>
                )}
              {userRole === "parent" && (
                <div className="px-4 pb-2 space-y-1">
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
              )}
            </div>
          ))}
        </div>
      )}
      {/* Older history only shows under "All" (Today and Week are fully loaded). */}
      {!doneCollapsed && filter === "all" && nextCursor && (
        <div className="mt-3 flex flex-col items-center gap-2">
          {loadMoreError && (
            <p
              role="alert"
              className="text-footnote text-[var(--danger-text)] text-center"
            >
              {overviewText("loadMoreFailed")} {loadMoreError}
            </p>
          )}
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            aria-busy={loadingMore}
            className="btn-tinted min-h-[44px] disabled:opacity-40"
          >
            {loadingMore
              ? overviewText("loading")
              : loadMoreError
                ? overviewText("tryAgain")
                : overviewText("loadMore")}
          </button>
        </div>
      )}
    </section>
  );
}
