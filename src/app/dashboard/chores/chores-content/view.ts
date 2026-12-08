import type { ReactNode } from "react";
import type { ChoresBoard } from "./use-chores-board";
import type { ChoreCompletionActions } from "./use-chore-completion-actions";
import type { ChoreRowActions } from "./use-chore-row-actions";
import type { ChoreLists } from "./use-chore-lists";

/** Everything ChoresContent derives per render, for the extracted pieces. */
export type ChoresView = ChoresBoard &
  ChoreCompletionActions &
  ChoreRowActions &
  ChoreLists & {
    renderOpenChore: (
      chore: ChoreLists["todayChores"][number],
      i: number,
    ) => ReactNode;
  };
