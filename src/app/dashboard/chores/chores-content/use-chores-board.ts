"use client";
import { useChorePreparationContext } from "@/components/chores/useChorePreparationContext";
import * as React from "react";
import { useDraftAwareRouter as useRouter } from "@/components/layout/owned-draft-navigation";
import { type ChorePresentation } from "@/components/chores/ChoreViewControls";
import { useChoreOverviewText } from "@/i18n/chore-overview";
import { useToast, useUndoToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { useDisplayLocale } from "@/components/ui/use-display-locale";
import { useDisplayPreferences } from "@/components/providers/display-preferences-provider";
import { useFeatureEnabled } from "@/components/providers/features-provider";
import { usePendingFormNavigationController } from "@/components/layout/pending-form-navigation";
import { useChoreVerificationText } from "@/i18n/chore-verification";
import { useProfileSetupText } from "@/i18n/profile-setup";
import { choreFormMessages, type ChoreFormMessage } from "@/i18n/chore-forms";
import { useTranslation } from "@/i18n";
import { usePersonFilter } from "@/lib/person-filter-preference";
import { choreSubjectKey, firstName, matchesPerson, shortNames } from "@/lib/person-display";
import {
  type FilterMode,
  NO_PEOPLE,
  type BoardChore,
  subjectName,
} from "./helpers";

import type { ChoresContentProps } from "./helpers";

// The chores board's props, state, refs and effects, in their original order.
// Callbacks live in use-chore-*-actions.ts; markup in ChoresContent.tsx.
export function useChoresBoard({
  requestedRoutineView = false,
  ownedCheck,
  chores,
  notificationFocus,
  familyMembers,
  currentUserId,
  userRole,
  familyId,
  routineSchedulesEnabled = false,
  historyCursor = null,
  preparationBacklinks: initialPreparationBacklinks = {},
  preparationContextEnabled = false,
  people = NO_PEOPLE,
}: ChoresContentProps) {
  const checkOwner = userRole === "parent" && ownedCheck?.owner?.userId === currentUserId
    && ownedCheck.owner.familyId === familyId ? ownedCheck.owner : null;
  const checkOwnerKey = checkOwner ? JSON.stringify(checkOwner) : null;
  const [ownedReview, setOwnedReview] = React.useState<{ choreId: string; decision: "approve" | "reject"; ownerKey: string } | null>(null);
  const [view, setView] = React.useState<"chores" | "routines">(requestedRoutineView ? "routines" : "chores");
  const [inlineRoutinePanelOpen, setInlineRoutinePanelOpen] =
    React.useState(true);
  const [inlineRoutinePanelLoaded, setInlineRoutinePanelLoaded] =
    React.useState(false);
  const [filter, setFilter] = React.useState<FilterMode>("today");
  const [seriesMode, setSeriesMode] = React.useState(false);
  // A newly requested view wins over the one picked here (previous-value
  // pattern: adjusted while rendering).
  const [shownRoutineRequest, setShownRoutineRequest] = React.useState(requestedRoutineView);
  if (shownRoutineRequest !== requestedRoutineView) {
    setShownRoutineRequest(requestedRoutineView);
    setView(requestedRoutineView ? "routines" : "chores");
  }
  const overviewText = useChoreOverviewText();
  const presentation: ChorePresentation =
    view === "routines" ? "routines" : seriesMode ? "series" : filter;
  const changePresentation = (next: ChorePresentation) => {
    setSeriesMode(next === "series");
    setView(next === "routines" ? "routines" : "chores");
    if (next !== "routines") {
      const nextFilter = next === "series" ? "all" : next;
      setFilter(nextFilter);
      // Match the original native disclosure defaults: Today opens, while
      // Week/Series/All start collapsed when their range appears.
      setInlineRoutinePanelOpen(nextFilter === "today");
    }
  };
  const [localChores, setLocalChores] = React.useState(chores);
  const [focusTarget, setFocusTarget] = React.useState(notificationFocus?.target ?? null);
  const [focusNeedsRefresh, setFocusNeedsRefresh] = React.useState(false);
  const [shownFocusRequest, setShownFocusRequest] = React.useState(notificationFocus?.target);
  if (shownFocusRequest !== notificationFocus?.target) {
    setShownFocusRequest(notificationFocus?.target);
    setFocusTarget(notificationFocus?.target ?? null);
    setFocusNeedsRefresh(false);
  }
  // Read by completion callbacks after their request settles.
  const focusTargetRef = React.useRef(focusTarget);
  React.useLayoutEffect(() => {
    focusTargetRef.current = focusTarget;
  });
  const completionBusyRef = React.useRef(new Set<string>());
  const [completionBusyIds, setCompletionBusyIds] = React.useState(new Set<string>());
  const completionRequests = React.useRef(new Set<AbortController>());
  const completionOwner = React.useRef({ userId: currentUserId, familyId, role: userRole, epoch: 0, live: true });
  // A different account, family or role ends the old completions before any
  // event or effect of the new one runs.
  React.useLayoutEffect(() => {
    const owner = completionOwner.current;
    if (owner.userId !== currentUserId || owner.familyId !== familyId || owner.role !== userRole) {
      completionRequests.current.forEach(request => request.abort());
      completionOwner.current = { userId: currentUserId, familyId, role: userRole, epoch: owner.epoch + 1, live: true };
    }
  }, [currentUserId, familyId, userRole]);
  React.useEffect(() => {
    completionOwner.current.live = true;
    return () => { completionOwner.current.live = false; completionOwner.current.epoch++; completionRequests.current.forEach(request => request.abort()); };
  }, []);

  const preparationContext = useChorePreparationContext(
    familyId ? { userId: currentUserId, familyId } : undefined,
    localChores.map((chore) => chore.id),
    preparationContextEnabled && ["parent", "child", "teen"].includes(userRole),
  );
  const preparationBacklinks = preparationContextEnabled
    ? preparationContext.backlinks
    : initialPreparationBacklinks;
  const routineOrigins = preparationContext.origins;
  const ownPreparationContext = preparationContext.ownContext;
  const [doneCollapsed, setDoneCollapsed] = React.useState(true);
  const { addToast } = useToast();
  const showUndo = useUndoToast();
  const { t } = useTranslation();
  const profileText = useProfileSetupText();
  const message = React.useCallback(
    (key: ChoreFormMessage, params?: Record<string, string | number>) =>
      t(key, params, choreFormMessages),
    [t],
  );
  // Points & streaks (#248). When off, the page's server component already
  // omits each chore's points and streak; this only decides what to draw.
  const { quiet } = useDisplayPreferences();
  const gamificationEnabled = useFeatureEnabled("gamification");
  const gamification = gamificationEnabled && !quiet;
  const [reassignTarget, setReassignTarget] = React.useState<string | null>(
    null,
  );
  const router = useRouter();
  const [nextCursor, setNextCursor] = React.useState(historyCursor);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [loadMoreError, setLoadMoreError] = React.useState<string | null>(null);
  // New server chores replace the local copy and its paging (previous-value
  // pattern: adjusted while rendering).
  const [shownServerPage, setShownServerPage] = React.useState({ chores, historyCursor });
  if (shownServerPage.chores !== chores || shownServerPage.historyCursor !== historyCursor) {
    setShownServerPage({ chores, historyCursor });
    setLocalChores(chores);
    setNextCursor(historyCursor);
    setLoadMoreError(null);
  }
  // Due dates are shown in the viewer's locale ("Oct 5", "5 Oct"); stored
  // due_date values and the snooze payload stay YYYY-MM-DD.
  const displayLocale = useDisplayLocale();
  const verificationText = useChoreVerificationText();
  // Who each chore is for: first names (full names only when two people share
  // one) and the colour each person has everywhere else.
  const peopleByKey = React.useMemo(
    () => new Map(people.map((person) => [person.key, person])),
    [people],
  );
  const peopleShortNames = React.useMemo(() => shortNames(people), [people]);
  const peopleKeys = React.useMemo(
    () => people.map((person) => person.key),
    [people],
  );
  const [personFilter, setPersonFilter] = usePersonFilter(
    "chores",
    peopleKeys,
  );
  const choreKey = (chore: BoardChore) => choreSubjectKey(chore);
  const chorePerson = (chore: BoardChore) => {
    const key = choreKey(chore);
    return key ? (peopleByKey.get(key) ?? null) : null;
  };
  const choreOwnerName = (chore: BoardChore) => {
    const key = choreKey(chore);
    const short = key ? peopleShortNames.get(key) : undefined;
    if (short) return short;
    const name = subjectName(chore);
    return name ? firstName(name) : null;
  };
  const forChosenPerson = (chore: BoardChore) => {
    const key = choreKey(chore);
    return matchesPerson(key ? [key] : [], personFilter);
  };
  const verificationBusyRef = React.useRef(new Set<string>());
  const verificationDialogRef = React.useRef<string | null>(null);
  const verificationCancelRef = React.useRef<HTMLButtonElement>(null);
  const verificationReasonRef = React.useRef<HTMLTextAreaElement>(null);
  const verificationRetryRef = React.useRef<HTMLButtonElement>(null);
  const verificationFallbackRef = React.useRef<HTMLButtonElement | null>(null);
  const deleteFallbackRef = React.useRef<HTMLButtonElement | null>(null);
  const deletePendingRef = React.useRef<string | null>(null);
  const deleteCancelRef = React.useRef<HTMLButtonElement>(null);
  const deleteRetryRef = React.useRef<HTMLButtonElement>(null);
  const deleteRefreshRef = React.useRef<HTMLButtonElement>(null);
  const deleteFallbackConsumedRef = React.useRef(0);
  const verificationFallbackConsumedRef = React.useRef(0);
  const verificationFallbackCancelledRef = React.useRef(0);
  const [verificationFallbackRequest, requestVerificationFallback] =
    React.useState(0);
  const [deleteFallbackRequest, requestDeleteFallback] = React.useState(0);
  const [verificationBusyIds, setVerificationBusyIds] = React.useState(
    new Set<string>(),
  );
  const [verificationDialog, setVerificationDialog] = React.useState<{
    choreId: string;
    notes: string;
    error: string | null;
  } | null>(null);
  const [deleteDialog, setDeleteDialog] = React.useState<{
    choreId: string;
    error: string | null;
    notFound: boolean;
    pending: boolean;
  } | null>(null);
  // Keep the destructive confirmation on the current route while the DELETE
  // or its explicit recovery readback is pending. The shared controller owns
  // the browser Back sentinel and prevents a stale page transition from
  // unmounting this dialog before the request settles.
  usePendingFormNavigationController(Boolean(deleteDialog?.pending) || completionBusyIds.size > 0);

  const scheduleVerificationFallback = React.useCallback(() => {
    window.setTimeout(() => {
      const active = document.activeElement;
      if (
        (active === document.body || !active?.isConnected) &&
        verificationFallbackRef.current?.isConnected
      ) {
        verificationFallbackRef.current.focus();
      }
    }, 0);
  }, []);

  // A successful send-back removes the opener row at the same time as the
  // dialog. Dialog's passive cleanup can only restore a connected opener, so
  // wait until that cleanup has run before focusing the stable page control.
  React.useEffect(() => {
    if (
      !verificationFallbackRequest ||
      !verificationDialog ||
      verificationFallbackRequest <= verificationFallbackConsumedRef.current
    )
      return;
    verificationFallbackCancelledRef.current = verificationFallbackRequest;
  }, [verificationDialog, verificationFallbackRequest]);

  React.useEffect(() => {
    if (
      !verificationFallbackRequest ||
      verificationDialog ||
      verificationFallbackRequest <= verificationFallbackConsumedRef.current ||
      verificationFallbackRequest === verificationFallbackCancelledRef.current
    )
      return;
    let cancelled = false;
    queueMicrotask(() => {
      if (
        cancelled ||
        verificationDialog ||
        verificationFallbackRequest === verificationFallbackCancelledRef.current
      )
        return;
      const fallback = verificationFallbackRef.current;
      if (!fallback) return;
      fallback.focus();
      verificationFallbackConsumedRef.current = verificationFallbackRequest;
    });
    return () => {
      cancelled = true;
    };
  }, [verificationDialog, verificationFallbackRequest]);

  // Keep keyboard focus on the recovery action after a failed decision. The
  // request clears its busy latch in a later render, so waiting for that
  // transition also avoids focusing the disabled button while the request is
  // still in flight.
  React.useEffect(() => {
    if (!verificationDialog?.error || verificationBusyIds.size > 0) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) verificationRetryRef.current?.focus();
    });
    return () => {
      cancelled = true;
    };
  }, [verificationBusyIds.size, verificationDialog?.error]);

  // A DELETE failure leaves the target and its confirmation mounted. Move
  // focus to the explicit recovery action after the request latch clears.
  React.useEffect(() => {
    if (!deleteDialog?.error || deleteDialog.pending) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      (deleteDialog.notFound
        ? deleteRefreshRef
        : deleteRetryRef
      ).current?.focus();
    });
    return () => {
      cancelled = true;
    };
  }, [deleteDialog?.error, deleteDialog?.notFound, deleteDialog?.pending]);

  // The action sheet unmounts its opener before the confirmation dialog opens.
  // After a close or successful removal, return focus to the stable filter
  // control rather than leaving keyboard users on document.body.
  React.useEffect(() => {
    if (
      !deleteFallbackRequest ||
      deleteDialog ||
      deleteFallbackRequest <= deleteFallbackConsumedRef.current
    )
      return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      deleteFallbackRef.current?.focus();
      deleteFallbackConsumedRef.current = deleteFallbackRequest;
    });
    return () => {
      cancelled = true;
    };
  }, [deleteDialog, deleteFallbackRequest]);


  return {
    requestedRoutineView,
    ownedCheck,
    chores,
    notificationFocus,
    familyMembers,
    currentUserId,
    userRole,
    familyId,
    routineSchedulesEnabled,
    historyCursor,
    initialPreparationBacklinks,
    preparationContextEnabled,
    people,
    ownedReview,
    setOwnedReview,
    view,
    setView,
    inlineRoutinePanelOpen,
    setInlineRoutinePanelOpen,
    inlineRoutinePanelLoaded,
    setInlineRoutinePanelLoaded,
    filter,
    setFilter,
    seriesMode,
    setSeriesMode,
    localChores,
    setLocalChores,
    focusTarget,
    setFocusTarget,
    focusNeedsRefresh,
    setFocusNeedsRefresh,
    completionBusyIds,
    setCompletionBusyIds,
    doneCollapsed,
    setDoneCollapsed,
    reassignTarget,
    setReassignTarget,
    nextCursor,
    setNextCursor,
    loadingMore,
    setLoadingMore,
    loadMoreError,
    setLoadMoreError,
    personFilter,
    setPersonFilter,
    verificationFallbackRequest,
    requestVerificationFallback,
    deleteFallbackRequest,
    requestDeleteFallback,
    verificationBusyIds,
    setVerificationBusyIds,
    verificationDialog,
    setVerificationDialog,
    deleteDialog,
    setDeleteDialog,
    checkOwner,
    checkOwnerKey,
    overviewText,
    presentation,
    changePresentation,
    focusTargetRef,
    completionBusyRef,
    completionRequests,
    completionOwner,
    preparationContext,
    preparationBacklinks,
    routineOrigins,
    ownPreparationContext,
    showUndo,
    profileText,
    message,
    gamificationEnabled,
    gamification,
    router,
    displayLocale,
    verificationText,
    peopleByKey,
    peopleShortNames,
    peopleKeys,
    choreKey,
    chorePerson,
    choreOwnerName,
    forChosenPerson,
    verificationBusyRef,
    verificationDialogRef,
    verificationCancelRef,
    verificationReasonRef,
    verificationRetryRef,
    verificationFallbackRef,
    deleteFallbackRef,
    deletePendingRef,
    deleteCancelRef,
    deleteRetryRef,
    deleteRefreshRef,
    deleteFallbackConsumedRef,
    verificationFallbackConsumedRef,
    verificationFallbackCancelledRef,
    scheduleVerificationFallback,
    addToast,
    t,
    quiet,
  };
}

export type ChoresBoard = ReturnType<typeof useChoresBoard>;
