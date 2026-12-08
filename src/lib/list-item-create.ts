export interface NewListItem {
  listId: string
  content: string
  quantity?: number
  category?: string
  notes?: string
  amount?: number
  unit?: string
  ingredient_id?: string
}

export type CreateListItemResult =
  | { ok: true; item: Record<string, unknown> }
  | { ok: false; reason: 'list_not_found' | 'ingredient_not_found' | 'not_grocery' }
