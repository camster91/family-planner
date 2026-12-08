import {
  resolveGrocerySection,
  sectionNameKey,
  type GrocerySectionId,
} from '@/lib/grocery-sections'

/** The fields section resolution needs from one list row. */
export interface SectionRow {
  content: string
  ingredient?: { name?: string | null; section?: string | null } | null
}

/** Prisma `include` for the ingredient fields section resolution reads. */
export const SECTION_INGREDIENT_SELECT = { select: { name: true, section: true } } as const

/** Resolved section for each row, in order: override → ingredient section → keyword map → other. */
export function sectionsFor(rows: ReadonlyArray<SectionRow>, overrides: Record<string, string>): GrocerySectionId[] {
  return rows.map((r) =>
    resolveGrocerySection({
      override: overrides[sectionNameKey(r.content)],
      ingredientSection: r.ingredient?.section ?? null,
      name: r.content,
      ingredientName: r.ingredient?.name ?? null,
    })
  )
}

// ---------------------------------------------------------------------------
// "Move to…"

export type MoveResult =
  | { ok: true; nameKey: string; override: GrocerySectionId | null; sections: Record<string, GrocerySectionId> }
  | { ok: false; status: 400 | 404; code: 'ITEM_NOT_FOUND' | 'LIST_NOT_GROCERY'; message: string }
// ---------------------------------------------------------------------------
// Sort switch

export type SortResult =
  | { ok: true; listId: string; sortBySection: boolean }
  | { ok: false; status: 400 | 404; code: 'LIST_NOT_FOUND' | 'LIST_NOT_GROCERY'; message: string }
// ---------------------------------------------------------------------------
// Walking order

/** Ticks on one list further apart than this start a new shopping trip. */
export const SHOPPING_SESSION_GAP_MS = 2 * 60 * 60 * 1000
/** Recent trips read to learn the order. */
export const WALKING_ORDER_SESSIONS_READ = 20
/** Trips older than this are removed when a new one starts (no scheduled job). */
export const SHOPPING_SESSION_RETENTION_MS = 180 * 24 * 60 * 60 * 1000
