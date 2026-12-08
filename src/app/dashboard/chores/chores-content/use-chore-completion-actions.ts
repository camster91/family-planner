"use client";
import { requestOwnedJson, runOwnedForeground } from "@/lib/owned-request-http";
import * as React from "react";
import {
  checkChore,
  setChoreDone,
  type ChoreTickResult,
  type CheckedChoreState,
} from "@/lib/chore-tick-client";
import { Dialog } from "@/components/ui/dialog";
import {
  CHORE_HISTORY_ORDER,
  CHORE_HISTORY_PAGE_SIZE,
  compareChoreOrder,
} from "@/lib/chore-paging";
import {
  type ChoresContentProps,
  isPausedProfileChore,
} from "./helpers";
import type { ChoresBoard } from "./use-chores-board";

// Paging, completing and checking chores.
export function useChoreCompletionActions(board: ChoresBoard) {
  const {
    ownedCheck,
    currentUserId,
    userRole,
    familyId,
    setOwnedReview,
    localChores,
    setLocalChores,
    focusTarget,
    setFocusTarget,
    setFocusNeedsRefresh,
    setCompletionBusyIds,
    nextCursor,
    setNextCursor,
    setLoadingMore,
    setLoadMoreError,
    requestVerificationFallback,
    setVerificationBusyIds,
    setVerificationDialog,
    checkOwner,
    checkOwnerKey,
    overviewText,
    focusTargetRef,
    completionBusyRef,
    completionRequests,
    completionOwner,
    showUndo,
    router,
    verificationText,
    verificationBusyRef,
    verificationDialogRef,
    scheduleVerificationFallback,
    addToast,
  } = board;
  // Older verified chores, one page at a time, newest first (opt-in paging,
  // O-19, `order=desc`). Rows
  // already on the page (and any local edits to them) win over the fetched copy.
  const handleLoadMore = React.useCallback(async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const params = new URLSearchParams({
        status: "verified",
        limit: String(CHORE_HISTORY_PAGE_SIZE),
        cursor: nextCursor,
        order: CHORE_HISTORY_ORDER,
      });
      const response = await fetch(`/api/chores?${params}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data.chores)) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : overviewText("retryMessage"),
        );
      }
      const page = data.chores as ChoresContentProps["chores"];
      setLocalChores((prev) => {
        const have = new Set(prev.map((c) => c.id));
        return [...prev, ...page.filter((c) => !have.has(c.id))].sort(
          compareChoreOrder,
        );
      });
      setNextCursor(
        typeof data.nextCursor === "string" ? data.nextCursor : null,
      );
    } catch (error) {
      setLoadMoreError(
        error instanceof Error ? error.message : overviewText("retryMessage"),
      );
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, overviewText, setLoadMoreError, setLoadingMore, setLocalChores, setNextCursor]);

  const handleCompleteChore = React.useCallback(
    async (choreId: string) => {
      const owner = completionOwner.current;
      if (!owner.live || owner.userId !== currentUserId || owner.familyId !== familyId || owner.role !== userRole || completionBusyRef.current.has(choreId)) return;
      const epoch = owner.epoch;
      const current = () => completionOwner.current.live && completionOwner.current.epoch === epoch;
      const target = localChores.find(c => c.id === choreId);
      if (target && isPausedProfileChore(target)) return;
      const focused = focusTarget?.id === choreId ? focusTarget : null;
      const request = new AbortController();
      completionRequests.current.add(request);
      completionBusyRef.current.add(choreId);
      setCompletionBusyIds(new Set(completionBusyRef.current));
      try {
        const result = await requestOwnedJson("/api/chores/complete", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choreId }), signal: request.signal,
        }, 32 * 1024);
        if (!current()) return;
        if (result.kind !== "reply") throw new Error(overviewText("completeUnconfirmed"));
        const data = result.body as { success?: unknown; choreId?: unknown; alreadyCompleted?: unknown; error?: unknown } | null;
        if (!result.response.ok) throw new Error(typeof data?.error === "string" ? data.error : overviewText("completeFailed"));
        if (data?.success !== true || (data.choreId !== undefined && data.choreId !== choreId)) throw new Error(overviewText("completeUnconfirmed"));
        if (data.alreadyCompleted === true) {
          // The existing terminal state may be verified, not merely completed.
          // Refresh its canonical projection rather than downgrading it locally.
          if (focusTargetRef.current?.id === choreId) setFocusNeedsRefresh(true);
          setFocusTarget(value => value?.id === choreId ? { ...value, canComplete: false } : value);
          router.refresh();
          return;
        }
        setLocalChores(previous => previous.map(c => c.id === choreId
          ? { ...c, status: "completed" as const, completed_at: new Date().toISOString() } : c));
        setFocusTarget(value => value?.id === choreId ? { ...value, status: "completed", canComplete: false } : value);
        showUndo({
          title: target || focused ? overviewText("doneTitle", { title: (target ?? focused)!.title }) : overviewText("choreDone"),
          onUndo: async () => {
            if (!current()) return;
            const undo = await runOwnedForeground<ChoreTickResult>(() => current()
              ? setChoreDone(choreId, false)
              : Promise.resolve({ ok: false, message: overviewText("completeUnconfirmed") }));
            if (!current()) return;
            if ("kind" in undo) {
              if (focusTargetRef.current?.id === choreId) setFocusNeedsRefresh(true);
              setFocusTarget(value => value?.id === choreId ? { ...value, canComplete: false } : value);
              addToast({ type: "error", title: overviewText("undoFailed"), message: overviewText("completeUnconfirmed") });
              return;
            }
            if (!undo.ok) {
              if (focusTargetRef.current?.id === choreId) setFocusNeedsRefresh(true);
              setFocusTarget(value => value?.id === choreId ? { ...value, canComplete: false } : value);
              addToast({ type: "error", title: overviewText("undoFailed"), message: undo.message });
              return;
            }
            setLocalChores(previous => previous.map(c => c.id === choreId ? { ...c, status: "pending" as const, completed_at: undefined } : c));
            setFocusTarget(value => value?.id === choreId ? { ...value, status: "pending", canComplete: true } : value);
          },
        });
      } catch (error) {
        if (current()) {
          if (focusTargetRef.current?.id === choreId) {
            setFocusNeedsRefresh(true);
            setFocusTarget(value => value?.id === choreId ? { ...value, canComplete: false } : value);
          }
          addToast({ type: "error", title: overviewText("completeFailed"), message: error instanceof Error ? error.message : overviewText("retryMessage") });
        }
      } finally {
        completionRequests.current.delete(request);
        completionBusyRef.current.delete(choreId);
        if (completionOwner.current.live) setCompletionBusyIds(new Set(completionBusyRef.current));
      }
    },
    [completionOwner, currentUserId, familyId, userRole, completionBusyRef, localChores, focusTarget, completionRequests, setCompletionBusyIds, overviewText, setLocalChores, setFocusTarget, showUndo, focusTargetRef, setFocusNeedsRefresh, router, addToast],
  );

  // A parent checks a chore a child marked done. Status changes go
  // through POST /api/chores/verify; PATCH /api/chores drops status fields, so
  // the old PATCH here silently did nothing. Optimistic, then the server's
  // state; a failure puts the row back and says why.
  const submitVerification = React.useCallback(
    async (choreId: string, decision: "approve" | "reject", notes?: string) => {
      if (ownedCheck !== undefined || verificationBusyRef.current.has(choreId)) return;
      const before = localChores.find((c) => c.id === choreId);
      if (!before) return;
      if (isPausedProfileChore(before)) return;

      // This ref is the synchronous latch. React state alone would allow two
      // same-tick touch/keyboard activations to send duplicate POSTs.
      verificationBusyRef.current.add(choreId);
      setVerificationBusyIds((previous) => {
        const next = new Set(previous);
        next.add(choreId);
        return next;
      });
      if (decision === "reject") {
        setVerificationDialog((current) =>
          current?.choreId === choreId ? { ...current, error: null } : current,
        );
      }

      const applyServer = (state: CheckedChoreState) =>
        setLocalChores((prev) =>
          prev.map((c) =>
            c.id === choreId
              ? {
                  ...c,
                  status: state.status,
                  photo_verified: state.photo_verified,
                  verified_at: state.verified_at ?? undefined,
                  verified_notes: state.verified_notes ?? undefined,
                  completed_at: state.completed_at ?? undefined,
                }
              : c,
          ),
        );
      setLocalChores((prev) =>
        prev.map((c) =>
          c.id === choreId
            ? decision === "approve"
              ? { ...c, status: "verified" as const }
              : {
                  ...c,
                  status: "pending" as const,
                  completed_at: undefined,
                  verified_notes: notes,
                }
            : c,
        ),
      );
      try {
        const result = await checkChore(choreId, decision, notes);
        if (!result.ok) {
          // Show what the server has now (a 409 carries it); otherwise put the row back.
          if (result.chore) applyServer(result.chore);
          else
            setLocalChores((prev) =>
              prev.map((c) => (c.id === choreId ? before : c)),
            );
          if (decision === "reject") {
            // Keep the dialog and its notes mounted so network, validation and
            // conflict responses can be retried without re-entering the note.
            setVerificationDialog((current) =>
              current?.choreId === choreId
                ? { ...current, error: result.message }
                : current,
            );
          } else {
            addToast({
              type: "error",
              title: verificationText("verifyFailed", undefined),
              message: result.message,
            });
          }
          return;
        }
        if (result.chore) applyServer(result.chore);
        if (decision === "reject") {
          verificationDialogRef.current = null;
          setVerificationDialog(null);
          // A successful send-back removes the row that opened the dialog.
          // Return focus to a stable, 44px page control after Dialog's cleanup
          // has finished instead of leaving keyboard users on document.body.
          requestVerificationFallback((request) => request + 1);
        }
        addToast(
          decision === "approve"
            ? {
                type: "success",
                title: verificationText("verifiedTitle", undefined),
                message: verificationText("verifiedMessage", {
                  title: before.title,
                }),
              }
            : {
                type: "success",
                title: verificationText("sentBackTitle", undefined),
                message: verificationText("sentBackMessage", {
                  title: before.title,
                }),
              },
        );
      } finally {
        verificationBusyRef.current.delete(choreId);
        setVerificationBusyIds((previous) => {
          const next = new Set(previous);
          next.delete(choreId);
          return next;
        });
      }
    },
    [ownedCheck, verificationBusyRef, localChores, setVerificationBusyIds, setLocalChores, setVerificationDialog, addToast, verificationText, verificationDialogRef, requestVerificationFallback],
  );

  const closeVerificationDialog = React.useCallback(() => {
    const choreId = verificationDialogRef.current;
    if (!choreId || verificationBusyRef.current.has(choreId)) return;
    verificationDialogRef.current = null;
    setVerificationDialog(null);
    scheduleVerificationFallback();
  }, [scheduleVerificationFallback, setVerificationDialog, verificationBusyRef, verificationDialogRef]);

  const handleCheckChore = React.useCallback(
    (choreId: string, decision: "approve" | "reject") => {
      if (
        verificationBusyRef.current.has(choreId) ||
        verificationDialogRef.current === choreId
      )
        return;
      const chore = localChores.find((c) => c.id === choreId);
      if (!chore || isPausedProfileChore(chore)) return;
      if (ownedCheck !== undefined) {
        if (!checkOwnerKey || !checkOwner) {
          addToast({ type: "error", title: verificationText("reviewOwnerChanged") });
          return;
        }
        setOwnedReview({ choreId, decision, ownerKey: checkOwnerKey });
        return;
      }
      if (decision === "reject") {
        verificationDialogRef.current = choreId;
        setVerificationDialog({ choreId, notes: "", error: null });
        return;
      }
      void submitVerification(choreId, decision);
    },
    [verificationBusyRef, verificationDialogRef, localChores, ownedCheck, submitVerification, checkOwnerKey, checkOwner, setOwnedReview, addToast, verificationText, setVerificationDialog],
  );

  return {
    handleLoadMore,
    handleCompleteChore,
    submitVerification,
    closeVerificationDialog,
    handleCheckChore,
  };
}

export type ChoreCompletionActions = ReturnType<typeof useChoreCompletionActions>;
