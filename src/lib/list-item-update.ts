/**
 * Input of PATCH /api/lists/items/update (#162, OFFLINE_SYNC.md
 * "Conflict policy"). The write is `updateD1ListItem`
 * (src/lib/cloudflare/list-write.ts).
 *
 * `checked` is an explicit desired state, never a toggle, and the last request
 * the server receives wins. Setting the state the item already has writes
 * nothing, which keeps the original `checked_by` / `checked_at` attribution.
 *
 * ADR-0007 (#251): optional `amount`, `unit` and `ingredient_id` (null clears).
 * An `ingredient_id` must belong to the item's household.
 */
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
