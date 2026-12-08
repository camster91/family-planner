/**
 * Recipe → grocery add (ADR-0007 child D, #253). Contract:
 * docs/architecture/MEALS_AND_GROCERIES.md §7.
 *
 * `POST /api/lists/items/from-recipe` wraps `addRecipeToGroceries` in
 * `withIdempotency` (key required); `POST /api/lists/items/undo-add` calls
 * `undoRecipeAdd`. `resolveDefaultGroceryList` is the one server rule for
 * "which grocery list" (O-4), shared with the capture flow.
 *
 * Duplicate rules (ADR-0007 "Duplicate and provenance rules"):
 * - Same `Idempotency-Key`: `withIdempotency` replays; this code never runs twice.
 * - Same ingredient, same source (`meal:<id>`, else `recipe:<id>`), still open
 *   on the same list: skipped by the partial unique index
 *   `ListItem_open_recipe_source_key` through `createMany({ skipDuplicates })`
 *   (`ON CONFLICT DO NOTHING`), so two different keys racing from two devices
 *   still leave one open row. Reported as `alreadyOnListCount`.
 * - Different source (another meal): its own row.
 * - Checked rows are outside the partial index, so they never block.
 * - Free-text lookalike (no `ingredient_id`, same normalized content): the row
 *   is still added and the pair is reported in `possibleDuplicates`; nothing is
 *   merged.
 *
 * Household ownership is nested: the recipe, meal and list are looked up with
 * the caller's `family_id`, so another household's id answers exactly like a
 * missing one. The ingredient ids come from the recipe itself, never from the
 * client unchecked.
 */
import { z } from "zod";
import {
  addFromRecipeSchema,
  ADD_FROM_RECIPE_ACTION,
  DEFAULT_GROCERY_LIST_NAME,
  FROM_RECIPE_MAX_INGREDIENTS,
  POSSIBLE_DUPLICATES_LIMIT,
  UNDO_WINDOW_MS,
  recipeGroceryAmount,
} from "@/lib/grocery-from-recipe-contract";
import type { AddFromRecipeInput } from "@/lib/grocery-from-recipe-contract";

export {
  addFromRecipeSchema,
  ADD_FROM_RECIPE_ACTION,
  DEFAULT_GROCERY_LIST_NAME,
  FROM_RECIPE_MAX_INGREDIENTS,
  POSSIBLE_DUPLICATES_LIMIT,
  UNDO_WINDOW_MS,
  recipeGroceryAmount,
} from "@/lib/grocery-from-recipe-contract";
export type { AddFromRecipeInput } from "@/lib/grocery-from-recipe-contract";
const idString = z.string().trim().min(1).max(128);

export const undoAddSchema = z.object({ requestId: idString }).strict();

export interface PossibleDuplicate {
  ingredientId: string;
  matchedItemId: string;
}

/** Compact and bounded so it always fits the idempotency replay cap (8 KiB). */
export interface AddFromRecipeResponse {
  listId: string;
  listName: string;
  requestId: string;
  createdCount: number;
  alreadyOnListCount: number;
  possibleDuplicates: PossibleDuplicate[];
  possibleDuplicatesTruncated: boolean;
  /**
   * When undo stops being accepted (the request record's creation plus
   * `UNDO_WINDOW_MS`). Absolute, so a replay received minutes later does not
   * restart the window on the client.
   */
  undoExpiresAt: string;
}

export interface UndoAddResponse {
  requestId: string;
  removedCount: number;
  /** Rows of that request someone already ticked; undo leaves them. */
  keptCheckedCount: number;
}

export type FromRecipeErrorCode =
  | "RECIPE_NOT_FOUND"
  | "RECIPE_HAS_NO_INGREDIENTS"
  | "INGREDIENT_NOT_IN_RECIPE"
  | "BATCH_NOT_FOUND"
  | "BATCH_ALREADY_PREPARED"
  | "BATCH_SERVINGS_MISMATCH"
  | "MEAL_NOT_FOUND"
  | "MEAL_RECIPE_MISMATCH"
  | "LIST_NOT_FOUND"
  | "LIST_NOT_GROCERY"
  | "UNDO_NOT_FOUND"
  | "UNDO_NOT_ALLOWED"
  | "UNDO_WINDOW_EXPIRED"
  | "UNDO_IN_PROGRESS";

export interface ErrorBody {
  error: { code: FromRecipeErrorCode; message: string; retryable: boolean };
}

// ---------------------------------------------------------------------------
// Default list (O-4)

export interface ResolvedList {
  id: string;
  name: string;
  type: string;
  created: boolean;
}

/** Advisory-lock key: one per household, namespaced so it never meets another lock user. */
export function defaultGroceryListLockKey(familyId: string): string {
  return `default-grocery-list:${familyId}`;
}

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------
// Undo (O-5)
