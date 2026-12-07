"use client";
import { ChoreNotificationFocus } from "@/components/chores/ChoreNotificationFocus";
import { Plus, CheckSquare } from "lucide-react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { RecurringChoreRows } from "@/components/chores/RecurringChoreRows";
import { ChoreViewControls } from "@/components/chores/ChoreViewControls";
import { EmptyState } from "@/components/ui/empty-state";
import { MOTION } from "@/lib/brand-illustrations";
import { LargeHeader } from "@/components/ui/large-header";
import { cn } from "@/lib/utils";
import { PersonFilter } from "@/components/ui/person-filter";
import {
  type ChoresContentProps,
  choresSubtitle,
} from "./chores-content/helpers";
import { ReassignModal } from "./chores-content/ReassignModal";
import { useChoresBoard } from "./chores-content/use-chores-board";
import { useChoreCompletionActions } from "./chores-content/use-chore-completion-actions";
import { useChoreRowActions } from "./chores-content/use-chore-row-actions";
import { useChoreLists } from "./chores-content/use-chore-lists";
import { createOpenChoreRenderer } from "./chores-content/open-chore-row";
import { ChoresToCheckSection } from "./chores-content/ChoresToCheckSection";
import { DoneChoresSection } from "./chores-content/DoneChoresSection";
import { ChoreDeleteDialog } from "./chores-content/ChoreDeleteDialog";
import { ChoreVerificationDialog } from "./chores-content/ChoreVerificationDialog";

// Routine stacks and parent scheduling are optional workspaces. Keep their
// graph out of the default chores hydration path and load it only after a
// person enters the routines view or opens the inline routine disclosure.
const DeferredRoutineStacks = dynamic(
  () =>
    import("@/components/chores/RoutineStacks").then(
      ({ RoutineStacks }) => RoutineStacks,
    ),
  { ssr: false, loading: () => null },
);
const DeferredRoutineScheduleEntry = dynamic(
  () =>
    import("@/components/chores/RoutineScheduleEntry").then(
      ({ RoutineScheduleEntry }) => RoutineScheduleEntry,
    ),
  { ssr: false, loading: () => null },
);

const DeferredOwnedChoreReview = dynamic(
  () => import("@/components/chores/OwnedChoreReview").then(module => module.OwnedChoreReview),
  { ssr: false, loading: () => null },
);

export default function ChoresContent(props: ChoresContentProps) {
  const board = useChoresBoard(props);
  const completion = useChoreCompletionActions(board);
  const rowActions = useChoreRowActions(board);
  const lists = useChoreLists(board);
  const renderOpenChore = createOpenChoreRenderer({
    ...board,
    ...completion,
    ...rowActions,
    ...lists,
  });
  const {
    ownedCheck,
    chores,
    notificationFocus,
    familyMembers,
    currentUserId,
    userRole,
    familyId,
    routineSchedulesEnabled,
    people,
    ownedReview,
    setOwnedReview,
    view,
    inlineRoutinePanelOpen,
    setInlineRoutinePanelOpen,
    setInlineRoutinePanelLoaded,
    filter,
    setFilter,
    seriesMode,
    localChores,
    setLocalChores,
    focusTarget,
    focusNeedsRefresh,
    completionBusyIds,
    doneCollapsed,
    setDoneCollapsed,
    reassignTarget,
    setReassignTarget,
    nextCursor,
    loadingMore,
    loadMoreError,
    personFilter,
    setPersonFilter,
    verificationBusyIds,
    verificationDialog,
    setVerificationDialog,
    deleteDialog,
    checkOwner,
    checkOwnerKey,
    overviewText,
    presentation,
    changePresentation,
    preparationBacklinks,
    routineOrigins,
    ownPreparationContext,
    profileText,
    message,
    gamification,
    router,
    displayLocale,
    verificationText,
    choreOwnerName,
    forChosenPerson,
    verificationCancelRef,
    verificationReasonRef,
    verificationRetryRef,
    verificationFallbackRef,
    deleteFallbackRef,
    deleteCancelRef,
    deleteRetryRef,
    deleteRefreshRef,
    scheduleVerificationFallback,
  } = board;
  const {
    handleLoadMore,
    handleCompleteChore,
    submitVerification,
    closeVerificationDialog,
    handleCheckChore,
  } = completion;
  const {
    handleReassignChore,
    closeDeleteDialog,
    submitDelete,
    refreshAfterDeleteMiss,
  } = rowActions;
  const {
    now,
    filtered,
    routineRows,
    showInlineRoutines,
    inlineRoutinePanelMounted,
    choreById,
    todayChores,
    listChores,
    toCheckCount,
    doneChores,
  } = lists;

  return (
    <div>
      {ownedCheck !== undefined && checkOwner && ownedReview?.ownerKey === checkOwnerKey && (
        <DeferredOwnedChoreReview key={`${ownedReview.ownerKey}:${ownedReview.choreId}`}
          owner={checkOwner} choreId={ownedReview.choreId} initialDecision={ownedReview.decision}
          onSaved={state => setLocalChores(rows => rows.map(row => row.id === state.id ? {
            ...row, status: state.status, photo_verified: state.photo_verified,
            completed_at: state.completed_at ?? undefined, verified_at: state.verified_at ?? undefined,
            verified_notes: state.verified_notes ?? undefined,
          } : row))}
          onClose={() => { setOwnedReview(null); scheduleVerificationFallback(); router.refresh(); }} />
      )}
      {routineSchedulesEnabled &&
        userRole === "parent" &&
        view === "routines" && <DeferredRoutineScheduleEntry />}
      <LargeHeader
        title={overviewText("title")}
        subtitle={
          now
            ? choresSubtitle(
                todayChores.length,
                userRole === "parent" ? toCheckCount : 0,
                overviewText,
              )
            : undefined
        }
        trailing={
          <Link
            href="/dashboard/chores/create"
            className="btn-filled shrink-0"
            aria-label={overviewText("add")}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{overviewText("add")}</span>
          </Link>
        }
        className="px-4"
      />

      {notificationFocus && <div className="px-4 mb-4"><ChoreNotificationFocus target={focusTarget} canEdit={userRole === "parent" && !focusNeedsRefresh} onRefresh={focusNeedsRefresh ? () => router.refresh() : undefined} completing={!!focusTarget && completionBusyIds.has(focusTarget.id)} onComplete={handleCompleteChore} /></div>}

      <div className="px-4 mb-4">
        <ChoreViewControls
          value={presentation}
          range={filter}
          onChange={changePresentation}
          onRangeChange={setFilter}
          todayRef={(node) => {
            verificationFallbackRef.current = node;
            deleteFallbackRef.current = node;
          }}
        />
        <PersonFilter
          className="mt-3"
          people={people}
          value={personFilter}
          onChange={setPersonFilter}
          label={overviewText("personFilter")}
          everyoneLabel={overviewText("everyone")}
        />
      </div>

      <div className="space-y-6 px-4">
        {/* Parent-only: chores waiting for a check. First, because it is the
            parent's next action; below an "All clear!" it read as nothing to do. */}
        {userRole === "parent" && (
          <ChoresToCheckSection
            localChores={localChores}
            verificationBusyIds={verificationBusyIds}
            verificationDialog={verificationDialog}
            overviewText={overviewText}
            preparationBacklinks={preparationBacklinks}
            routineOrigins={routineOrigins}
            profileText={profileText}
            verificationText={verificationText}
            choreOwnerName={choreOwnerName}
            forChosenPerson={forChosenPerson}
            handleCheckChore={handleCheckChore}
          />
        )}
        <div
          className={cn(
            showInlineRoutines && listChores.length > 0
              ? "grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2 items-start"
              : "space-y-6",
          )}
        >
          {!now ? (
            <section
              aria-label={overviewText("title")}
              aria-busy="true"
              data-testid="chores-pending"
            >
              <div className="h-16 rounded-[var(--radius-xl)] bg-[var(--surface-fill)]" />
            </section>
          ) : view === "routines" ? null : listChores.length > 0 ? (
            <section>
              <p className="section-header">
                {overviewText(
                  seriesMode
                    ? "series"
                    : filter === "today"
                      ? "now"
                      : filter === "week"
                        ? "thisWeek"
                        : "toDo",
                )}
              </p>
              <div className="list-inset stagger">
                {filter === "today" ? (
                  listChores.map(renderOpenChore)
                ) : (
                  <RecurringChoreRows
                    chores={listChores}
                    now={now}
                    locale={displayLocale}
                    renderRow={renderOpenChore}
                  />
                )}
              </div>
            </section>
          ) : showInlineRoutines ? null : localChores.length === 0 &&
            !nextCursor ? (
            // Nothing loaded and no older history to page in: this household
            // has not added a chore yet, so "All clear!" would mislead. Say
            // what to do first instead.
            <EmptyState
              icon={CheckSquare}
              glyphColor="chore"
              title={overviewText("noChoresYet")}
              description={overviewText("noChoresYetHint")}
              action={
                <Link
                  href="/dashboard/chores/create"
                  className="btn-filled min-h-[44px]"
                  data-testid="chores-add-first"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>{overviewText("addFirstChore")}</span>
                </Link>
              }
            />
          ) : (
            <EmptyState
              icon={CheckSquare}
              glyphColor="chore"
              motion={MOTION.tea}
              title={overviewText("empty")}
              description={overviewText(
                seriesMode
                  ? "noSeries"
                  : filter === "today"
                    ? "emptyToday"
                    : "emptyRange",
              )}
            />
          )}
          {now && showInlineRoutines && (
            <details
              open={inlineRoutinePanelOpen}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                setInlineRoutinePanelOpen(open);
                if (open) setInlineRoutinePanelLoaded(true);
              }}
              className="min-w-0 rounded-[var(--radius-xl)] border border-[var(--surface-separator)]"
            >
              <summary className="min-h-[44px] cursor-pointer px-4 py-3 text-headline text-label-primary">
                {overviewText("routinePanel")}
              </summary>
              <div className="p-3 pt-0">
                {inlineRoutinePanelMounted && (
                  <DeferredRoutineStacks
                    routineOrigins={routineOrigins}
                    ownPreparationContext={ownPreparationContext}
                    preparationBacklinks={preparationBacklinks}
                    chores={routineRows}
                    userRole={userRole}
                    currentUserId={currentUserId}
                    familyId={familyId}
                    locale={displayLocale}
                    collapseRepeats={filter !== "today"}
                    showBuilder={false}
                    onComplete={handleCompleteChore}
                    renderOpenRow={(id) => {
                      const chore = choreById.get(id);
                      return chore ? renderOpenChore(chore, 0) : null;
                    }}
                  />
                )}
              </div>
            </details>
          )}
          {now && view === "routines" && (
            <div className="min-w-0">
              <DeferredRoutineStacks
                preparationBacklinks={preparationBacklinks}
                routineOrigins={routineOrigins}
                ownPreparationContext={ownPreparationContext}
                chores={filtered}
                userRole={userRole}
                currentUserId={currentUserId}
                familyId={familyId}
                locale={displayLocale}
                collapseRepeats={filter !== "today"}
                onComplete={handleCompleteChore}
              />
            </div>
          )}
        </div>

        {view === "chores" && doneChores.length > 0 && (
          <DoneChoresSection
            userRole={userRole}
            filter={filter}
            doneCollapsed={doneCollapsed}
            setDoneCollapsed={setDoneCollapsed}
            nextCursor={nextCursor}
            loadingMore={loadingMore}
            loadMoreError={loadMoreError}
            overviewText={overviewText}
            preparationBacklinks={preparationBacklinks}
            routineOrigins={routineOrigins}
            ownPreparationContext={ownPreparationContext}
            gamification={gamification}
            displayLocale={displayLocale}
            handleLoadMore={handleLoadMore}
            doneChores={doneChores}
          />
        )}
      </div>

      {/* Reassign modal */}
      {reassignTarget && (
        <ReassignModal
          familyMembers={familyMembers}
          onConfirm={(assigneeId) => {
            handleReassignChore(reassignTarget, assigneeId);
            setReassignTarget(null);
          }}
          onCancel={() => setReassignTarget(null)}
        />
      )}

      {deleteDialog && (
        <ChoreDeleteDialog
          deleteDialog={deleteDialog}
          message={message}
          deleteCancelRef={deleteCancelRef}
          deleteRetryRef={deleteRetryRef}
          deleteRefreshRef={deleteRefreshRef}
          closeDeleteDialog={closeDeleteDialog}
          submitDelete={submitDelete}
          refreshAfterDeleteMiss={refreshAfterDeleteMiss}
        />
      )}

      {ownedCheck === undefined && verificationDialog && (
        <ChoreVerificationDialog
          localChores={localChores}
          verificationBusyIds={verificationBusyIds}
          verificationDialog={verificationDialog}
          setVerificationDialog={setVerificationDialog}
          verificationText={verificationText}
          verificationCancelRef={verificationCancelRef}
          verificationReasonRef={verificationReasonRef}
          verificationRetryRef={verificationRetryRef}
          submitVerification={submitVerification}
          closeVerificationDialog={closeVerificationDialog}
        />
      )}
    </div>
  );
}
