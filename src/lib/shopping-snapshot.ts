/** List types whose unchecked items count as "things to buy" on the dashboard. */
export const SHOPPING_LIST_TYPES = ['grocery', 'shopping'] as const

export interface ShoppingSnapshotItem {
  id: string
  content: string
  quantity: number
  listId: string
  listName: string
}

export interface ShoppingSnapshot {
  /** Oldest open items first, capped at `limit`. */
  items: ShoppingSnapshotItem[]
  /** Total open items across the family's grocery/shopping lists. */
  total: number
}
