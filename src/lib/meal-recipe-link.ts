import { MEAL_RECIPE_SELECT } from '@/lib/recipes'

/** Relations every meal response includes. */
export const MEAL_INCLUDE = {
  cook: { select: { id: true, name: true } },
  creator: { select: { id: true, name: true } },
  recipe: { select: MEAL_RECIPE_SELECT },
} as const

export type MealLinkInput = {
  recipe_id?: unknown
  servings?: unknown
}

export type MealLinkResult =
  | {
      ok: true
      /** undefined: not sent; null: clear; string: a same-family recipe id. */
      recipeId: string | null | undefined
      recipeTitle: string | null
      servings: number | null | undefined
    }
  | { ok: false; error: string }
