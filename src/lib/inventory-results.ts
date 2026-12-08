// Inventory error codes and plain { status, body } outcomes. No Next.js import,
// so D1 write kernels (and the Worker read smoke) can use them.

export type InventoryErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_JSON'
  | 'INGREDIENT_NOT_FOUND'
  | 'INVENTORY_ITEM_NOT_FOUND'
  | 'INVENTORY_WRITE_FORBIDDEN'
  | 'INTERNAL_ERROR'
  // Consume / discard / undo (#158)
  | 'INVENTORY_ITEM_FINISHED'
  | 'INVENTORY_CONFLICT'
  | 'INVENTORY_ADJUSTMENT_NOT_FOUND'
  | 'INVENTORY_UNDO_CONFLICT'
  // Fridge photo scan (#265)
  | 'INVENTORY_SCAN_DISABLED'
  | 'INVENTORY_SCAN_FORBIDDEN'
  | 'INVALID_FORM'
  | 'LENGTH_REQUIRED'
  | 'IMAGE_TOO_LARGE'
  | 'UNSUPPORTED_IMAGE_TYPE'
  | 'RATE_LIMITED'
  | 'SCAN_DAILY_LIMIT'
  | 'SCAN_PROVIDER_UNAVAILABLE'
  | 'SCAN_UNREADABLE'

export const RETRYABLE: ReadonlySet<InventoryErrorCode> = new Set([
  'INTERNAL_ERROR',
  'INVENTORY_CONFLICT',
  'RATE_LIMITED',
  'SCAN_DAILY_LIMIT',
  'SCAN_PROVIDER_UNAVAILABLE',
  'SCAN_UNREADABLE',
])

/**
 * Route outcomes inside `withIdempotency` effects, which return a status and
 * body rather than a response (non-2xx outcomes are never stored).
 */
export function errorBody(code: InventoryErrorCode, message: string) {
  return { error: { code, message, retryable: RETRYABLE.has(code) } }
}
export const notFoundResult = () => ({ status: 404, body: errorBody('INVENTORY_ITEM_NOT_FOUND', 'Item not found') })
export const finishedResult = () => ({
  status: 409,
  body: errorBody('INVENTORY_ITEM_FINISHED', 'This item was already used up or thrown away.'),
})
export const effectError = (status: number, code: InventoryErrorCode, message: string) => ({
  status,
  body: errorBody(code, message),
})
