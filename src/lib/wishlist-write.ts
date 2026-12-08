import type { z } from 'zod'
import type {
  createWishlistItemSchema,
  updateWishlistItemSchema,
  wishlistStatusSchema,
} from '@/lib/validations'
type CreateInput = z.infer<typeof createWishlistItemSchema>
type UpdateInput = z.infer<typeof updateWishlistItemSchema>
type StatusInput = z.infer<typeof wishlistStatusSchema>
export type WishlistMutation = 'create' | 'update' | 'delete' | 'status'

const ACTIONS: Record<WishlistMutation, string> = {
  create: 'wishlist.create',
  update: 'wishlist.update',
  delete: 'wishlist.delete',
  status: 'wishlist.status',
}

/** Normalize the values already accepted by the legacy routes before hashing. */
export function normalizeWishlistCreate(input: CreateInput): CreateInput {
  return {
    title: input.title.trim(),
    link: input.link?.trim() || null,
    description: input.description?.trim() || null,
    approx_price: input.approx_price ?? null,
  }
}

export function normalizeWishlistUpdate(input: UpdateInput): UpdateInput {
  const out: UpdateInput = {}
  if (input.title !== undefined) out.title = input.title.trim()
  if (input.link !== undefined) out.link = input.link?.trim() || null
  if (input.description !== undefined) out.description = input.description?.trim() || null
  if (input.approx_price !== undefined) out.approx_price = input.approx_price
  return out
}

export function normalizeWishlistStatus(input: StatusInput): StatusInput {
  return {
    status: input.status,
    denied_reason: input.status === 'denied' ? input.denied_reason?.trim() : undefined,
  }
}

export const wishlistAction = (mutation: WishlistMutation) => ACTIONS[mutation]
