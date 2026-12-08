/**
 * Name and meal-type normalisation shared by the D1 food, import and export
 * code (first written for the ADR-0007 meal/grocery backfill, since retired).
 */

/** Source tag on records the ADR-0007 backfill created; exports still recognise it. */
export const BACKFILL_SOURCE_APP = 'fp-canonical-149'
export const IMPORTED_LIST_DESCRIPTION = 'Imported from Meal Planner'

export const CANONICAL_MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const
export type CanonicalMealType = (typeof CANONICAL_MEAL_TYPES)[number]

/** `lower(trim())`; anything outside the canonical set is null (skip, never coerce). */
export function normalizeMealType(raw: string | null | undefined): CanonicalMealType | null {
  const t = (raw ?? '').trim().toLowerCase()
  return (CANONICAL_MEAL_TYPES as readonly string[]).includes(t) ? (t as CanonicalMealType) : null
}

/** Comparison key for names: NFC, trimmed, inner whitespace collapsed, lower-cased. */
export function normalizeName(raw: string | null | undefined): string {
  return (raw ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Trimmed display text; empty string when nothing is left. */
export function cleanContent(raw: string | null | undefined): string {
  return (raw ?? '').trim()
}

/** Same meal when both names are present and normalise equal. */
export function mealNamesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeName(a)
  return x !== '' && x === normalizeName(b)
}

/** Ingredient id for a free-text name when exactly one same-family ingredient normalises equal. */
export function matchIngredient(name: string, ingredients: ReadonlyArray<{ id: string; name: string }>): string | null {
  const key = normalizeName(name)
  if (!key) return null
  const hits = ingredients.filter((i) => normalizeName(i.name) === key)
  return hits.length === 1 ? hits[0].id : null
}
