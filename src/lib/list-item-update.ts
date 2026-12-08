/**
 * The write behind PATCH /api/lists/items/update (#162, OFFLINE_SYNC.md
 * "Conflict policy").
 *
 * `checked` is an explicit desired state, never a toggle, and the last request
 * the server receives wins. The compare-and-write runs in one transaction that
 * first locks the item row (`SELECT … FOR UPDATE`), so concurrent requests for
 * the same item are applied one after another in lock order: each one compares
 * against the state its predecessor committed, and its response is the row as
 * it left it. Setting the state the item already has writes nothing, which
 * keeps the original `checked_by` / `checked_at` attribution.
 *
 * ADR-0007 (#251): optional `amount`, `unit` and `ingredient_id` (null clears).
 * An `ingredient_id` must belong to the item's household (a foreign or missing
 * id is the same 400). Unticking a recipe-added row whose (list, ingredient,
 * source) already has another open row violates the partial unique index
 * `ListItem_open_recipe_source_key`; that `P2002` is answered as 409
 * `DUPLICATE_OPEN_ITEM`, which the #247 offline queue treats as a conflict.
 */
import type { Prisma } from '@prisma/client'
import type { PersonListItemAuthorityRefusal } from './person-list-item-authority'

export interface ListItemUpdate {
  itemId: string
  /** Server version precondition; optional for installed legacy clients. */
  expectedUpdatedAt?: string
  checked?: boolean
  content?: string
  quantity?: number
  category?: string
  notes?: string
  amount?: number | null
  unit?: string | null
  ingredient_id?: string | null
}

export const DUPLICATE_OPEN_ITEM = 'DUPLICATE_OPEN_ITEM'
export const LIST_ITEM_CHANGED = 'LIST_ITEM_CHANGED'

export type ListItemUpdateResult =
  | { status: 200; body: { success: true; item: Record<string, unknown> } }
  | { status: 409; body: { error: { code: 'IDEMPOTENCY_IN_PROGRESS'; message: string; retryable: true } } }
  | { status: 400 | 401 | 403 | 404; body: { error: string } }
  | { status: 409; body: { error: { code: typeof DUPLICATE_OPEN_ITEM | typeof LIST_ITEM_CHANGED; message: string; retryable: false } } }

/** Supplied only by personal routes; device auth stays in the device write coordinator. */
export type ListItemUpdateOptions = {
  receipt?: { recordId: string | null; action: 'list-item.update' | 'list-item.edit' }
  authorize?: (tx: Prisma.TransactionClient) => Promise<PersonListItemAuthorityRefusal | null>
}
