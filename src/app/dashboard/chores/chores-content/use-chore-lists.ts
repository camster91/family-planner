"use client";
import * as React from "react";
import { useLocalNow } from "@/components/ui/use-hydrated";
import { isDueWithinDays, toDateOnlyLocal, toDateOnlyUTC } from "@/lib/dates";
import { belongsToToday, isOpenChoreStatus } from "@/lib/chore-today";
import { compareChoreOrder } from "@/lib/chore-paging";
import {
  isActiveRepeatingChore,
} from "./helpers";
import type { ChoresBoard } from "./use-chores-board";

// The rows each section shows, derived on every render from the board state.
export function useChoreLists(board: ChoresBoard) {
  const {
    view,
    inlineRoutinePanelOpen,
    inlineRoutinePanelLoaded,
    setInlineRoutinePanelLoaded,
    filter,
    seriesMode,
    localChores,
    forChosenPerson,
  } = board;
  // "Today" and "Week" are the viewer's local days, unknown on the server
  // (O-31). Until hydration the day-based list is a placeholder, so the server
  // HTML and the first client render match; then the local filter applies.
  const now = useLocalNow();
  const filtered = now
    ? localChores.filter((c) => {
        if (!forChosenPerson(c)) return false;
        // Today also lists still-open overdue chores, labelled (owner
        // decision 2026-11-19, src/lib/chore-today.ts), like the board.
        if (filter === "today")
          return belongsToToday(
            toDateOnlyUTC(c.due_date),
            c.status,
            toDateOnlyLocal(now),
          );
        if (filter === "week") return isDueWithinDays(c.due_date, 7, now);
        return !seriesMode || isActiveRepeatingChore(c);
      })
    : [];

  const routineRows = filtered.filter(
    (c) => c.routine?.trim() || c.routine_stack_id,
  );
  const showInlineRoutines =
    view === "chores" &&
    !seriesMode &&
    filter !== "all" &&
    routineRows.length > 0;
  const inlineRoutinePanelMounted =
    (showInlineRoutines && inlineRoutinePanelOpen) || inlineRoutinePanelLoaded;
  React.useEffect(() => {
    // The Today disclosure starts open by design. Once it is visibly open,
    // latch the loaded component so closing it or changing views does not
    // discard its focus/progress context.
    if (showInlineRoutines && inlineRoutinePanelOpen) {
      setInlineRoutinePanelLoaded(true);
    }
  }, [inlineRoutinePanelOpen, setInlineRoutinePanelLoaded, showInlineRoutines]);
  const routineIds = new Set(
    showInlineRoutines ? routineRows.map((c) => c.id) : [],
  );
  const choreById = new Map(localChores.map((c) => [c.id, c]));
  const todayChores = filtered.filter((c) => isOpenChoreStatus(c.status));
  const listChores = todayChores.filter((c) => !routineIds.has(c.id));
  // Done by a child and waiting for a parent's check (any date).
  const toCheckCount = localChores.filter(
    (c) => c.status === "completed",
  ).length;
  // Newest first, so "Load more" (older history) continues at the bottom.
  const doneChores = filtered
    .filter((c) => c.status === "completed" || c.status === "verified")
    .sort((a, b) => compareChoreOrder(b, a));

  return {
    now,
    filtered,
    routineRows,
    showInlineRoutines,
    inlineRoutinePanelMounted,
    routineIds,
    choreById,
    todayChores,
    listChores,
    toCheckCount,
    doneChores,
  };
}

export type ChoreLists = ReturnType<typeof useChoreLists>;
