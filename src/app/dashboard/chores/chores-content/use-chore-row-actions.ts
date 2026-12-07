"use client";
import * as React from "react";
import { formatRelativeDueDate, snoozedDueDate } from "@/lib/dates";
import type { ChoresBoard } from "./use-chores-board";

// Snooze, reassign and delete for one chore row.
export function useChoreRowActions(board: ChoresBoard) {
  const {
    familyMembers,
    userRole,
    localChores,
    setLocalChores,
    requestDeleteFallback,
    setDeleteDialog,
    overviewText,
    message,
    displayLocale,
    deletePendingRef,
    addToast,
  } = board;
  const handleSnoozeChore = React.useCallback(
    async (choreId: string, currentDueDate: string) => {
      // due_date is date-only (UTC midnight): snoozing moves it to the next day,
      // never to a time of day.
      const newDueDay = snoozedDueDate(currentDueDate);
      try {
        const response = await fetch("/api/chores", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choreId, due_date: newDueDay }),
        });
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.error || overviewText("snoozeRequestFailed"));

        const storedDueDate: string =
          data.chore?.due_date ?? `${newDueDay}T00:00:00.000Z`;
        setLocalChores((prev) =>
          prev.map((c) =>
            c.id === choreId ? { ...c, due_date: storedDueDate } : c,
          ),
        );
        addToast({
          type: "success",
          title: overviewText("snoozed"),
          message: overviewText("snoozedMessage", {
            date: formatRelativeDueDate(
              storedDueDate,
              new Date(),
              displayLocale,
              {
                today: overviewText("today"),
                tomorrow: overviewText("tomorrowInSentence"),
              },
            ),
          }),
        });
      } catch (error) {
        addToast({
          type: "error",
          title: overviewText("snoozeFailed"),
          message:
            error instanceof Error
              ? error.message
              : overviewText("retryMessage"),
        });
      }
    },
    [addToast, displayLocale, overviewText, setLocalChores],
  );

  const handleReassignChore = React.useCallback(
    async (choreId: string, assigneeId: string) => {
      try {
        const response = await fetch("/api/chores", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choreId, assigned_to: assigneeId }),
        });
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.error || overviewText("reassignRequestFailed"));

        setLocalChores((prev) =>
          prev.map((c) =>
            c.id === choreId
              ? {
                  ...c,
                  assigned_to: assigneeId,
                  assignee:
                    familyMembers.find((m) => m.id === assigneeId) ??
                    c.assignee,
                }
              : c,
          ),
        );
        addToast({
          type: "success",
          title: overviewText("reassigned"),
          message: overviewText("reassignedMessage"),
        });
      } catch (error) {
        addToast({
          type: "error",
          title: overviewText("reassignFailed"),
          message:
            error instanceof Error
              ? error.message
              : overviewText("retryMessage"),
        });
      }
    },
    [addToast, familyMembers, overviewText, setLocalChores],
  );

  const openDeleteDialog = React.useCallback((choreId: string) => {
    if (deletePendingRef.current) return;
    setDeleteDialog({ choreId, error: null, notFound: false, pending: false });
  }, [deletePendingRef, setDeleteDialog]);

  const closeDeleteDialog = React.useCallback(() => {
    if (deletePendingRef.current) return;
    setDeleteDialog(null);
    requestDeleteFallback((request) => request + 1);
  }, [deletePendingRef, requestDeleteFallback, setDeleteDialog]);

  const submitDelete = React.useCallback(
    async (choreId: string) => {
      if (deletePendingRef.current === choreId) return;
      if (!localChores.some((chore) => chore.id === choreId)) return;

      // React state is asynchronous; this ref closes the same-tick keyboard
      // and touch race before a second DELETE can be sent.
      deletePendingRef.current = choreId;
      setDeleteDialog((current) =>
        current?.choreId === choreId
          ? { ...current, error: null, notFound: false, pending: true }
          : current,
      );
      try {
        const response = await fetch("/api/chores", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choreId }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const mapped =
            response.status === 404
              ? message("deleteOccurrenceNotFound")
              : data.code === "RECURRING_SERIES_REQUIRES_STOP"
                ? userRole === "parent"
                  ? message("recurringSeriesRequiresStop")
                  : message("recurringSeriesParentOnly")
                : data.code === "RECURRING_ANCHOR_RETAINS_HISTORY"
                  ? message("recurringAnchorRetainsHistory")
                  : message("deleteOccurrenceRefused");
          setDeleteDialog((current) =>
            current?.choreId === choreId
              ? {
                  ...current,
                  error: mapped,
                  notFound: response.status === 404,
                  pending: false,
                }
              : current,
          );
          return;
        }
        setLocalChores((prev) => prev.filter((c) => c.id !== choreId));
        setDeleteDialog(null);
        requestDeleteFallback((request) => request + 1);
        addToast({
          type: "success",
          title: message("deleteOccurrenceSuccess"),
        });
      } catch {
        setDeleteDialog((current) =>
          current?.choreId === choreId
            ? {
                ...current,
                error: message("deleteOccurrenceUnknown"),
                notFound: false,
                pending: false,
              }
            : current,
        );
      } finally {
        deletePendingRef.current = null;
      }
    },
    [addToast, deletePendingRef, localChores, message, requestDeleteFallback, setDeleteDialog, setLocalChores, userRole],
  );

  const refreshAfterDeleteMiss = React.useCallback(
    async (choreId: string) => {
      if (deletePendingRef.current === choreId) return;
      deletePendingRef.current = choreId;
      setDeleteDialog((current) =>
        current?.choreId === choreId
          ? { ...current, error: null, pending: true }
          : current,
      );
      try {
        const response = await fetch(
          `/api/chores?id=${encodeURIComponent(choreId)}`,
          { cache: "no-store" },
        );
        if (response.status === 404) {
          setLocalChores((prev) => prev.filter((c) => c.id !== choreId));
          setDeleteDialog(null);
          requestDeleteFallback((request) => request + 1);
          addToast({
            type: "info",
            title: message("deleteOccurrenceGone"),
          });
          return;
        }
        setDeleteDialog((current) =>
          current?.choreId === choreId
            ? {
                ...current,
                error: response.ok
                  ? message("deleteOccurrenceStillExists")
                  : message("deleteOccurrenceRefreshFailed"),
                notFound: false,
                pending: false,
              }
            : current,
        );
      } catch {
        setDeleteDialog((current) =>
          current?.choreId === choreId
            ? {
                ...current,
                error: message("deleteOccurrenceRefreshFailed"),
                notFound: false,
                pending: false,
              }
            : current,
        );
      } finally {
        deletePendingRef.current = null;
      }
    },
    [addToast, deletePendingRef, message, requestDeleteFallback, setDeleteDialog, setLocalChores],
  );

  return {
    handleSnoozeChore,
    handleReassignChore,
    openDeleteDialog,
    closeDeleteDialog,
    submitDelete,
    refreshAfterDeleteMiss,
  };
}

export type ChoreRowActions = ReturnType<typeof useChoreRowActions>;
