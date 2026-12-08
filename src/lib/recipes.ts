/**
 * Canonical recipe write path (ADR-0007, #251).
 *
 * `Recipe`, `Ingredient` and `RecipeIngredient` are the only recipe models.
 * `/api/recipes[/id]` validates bodies here and resolves nested ingredients:
 *
 * - `{ ingredient_id, amount, ... }` must name an `Ingredient` of the caller's
 *   household. A foreign or missing id is the same 400, so the response never
 *   reveals whether another household's ingredient exists.
 * - `{ name, amount, ... }` is upserted by (family, normalized name): an
 *   existing same-family ingredient whose name normalises equal (NFC, trimmed,
 *   inner whitespace collapsed, case-insensitive) is reused; otherwise one is
 *   created with the cleaned display name.
 *
 * Roles (O-7): parent and teen create/edit, parent deletes, child reads.
 */
import type { Prisma } from "@prisma/client";
import type { IngredientLine } from "@/lib/recipe-input-contract";
export {
  RECIPE_MAX_INGREDIENTS,
  createRecipeSchema,
  updateRecipeSchema,
  type IngredientLine,
} from "@/lib/recipe-input-contract";

export function canEditRecipe(role: string | undefined | null): boolean {
  return role === "parent" || role === "teen";
}

export function canDeleteRecipe(role: string | undefined | null): boolean {
  return role === "parent";
}

/** Summary fields for list views and meal links. */
export const RECIPE_SUMMARY_SELECT = {
  id: true,
  title: true,
  description: true,
  prep_time: true,
  cook_time: true,
  servings: true,
  image_url: true,
  source_url: true,
  favorite: true,
  revision: true,
  created_by: true,
  created_at: true,
  updated_at: true,
} as const;

/** Full recipe with nested ingredients (never another household's rows: owned through the recipe). */
export const RECIPE_DETAIL_SELECT = {
  ...RECIPE_SUMMARY_SELECT,
  instructions: true,
  ingredients: {
    // Existing fields only: DB collation name order, then stable ingredient ID,
    // then join ID. Input array position is NOT an authored/persisted sequence.
    orderBy: [
      { ingredient: { name: "asc" } },
      { ingredient_id: "asc" },
      { id: "asc" },
    ] satisfies Prisma.RecipeIngredientOrderByWithRelationInput[],
    select: {
      id: true,
      amount: true,
      unit: true,
      note: true,
      ingredient: { select: { id: true, name: true, unit: true } },
    },
  },
} as const;

/** The meal-side summary (`GET /api/meals` `recipe`). */
export const MEAL_RECIPE_SELECT = {
  id: true,
  title: true,
  prep_time: true,
  cook_time: true,
  servings: true,
} as const;

/** Display form of an ingredient name: NFC, trimmed, inner whitespace collapsed. */
export function cleanIngredientName(raw: string): string {
  return raw.normalize("NFC").trim().replace(/\s+/g, " ");
}

export class RecipeInputError extends Error {}

export interface ResolvedLine {
  ingredient_id: string;
  amount: number;
  unit: string | null;
  note: string | null;
}
