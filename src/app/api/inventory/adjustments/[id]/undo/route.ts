import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { featureGate } from '@/lib/feature-gate-server'
import { refusePairedDevice } from '@/lib/device-route'
import { readIdempotencyKey } from '@/lib/idempotency'
import { canWriteInventory } from '@/lib/inventory'
import { inventoryError, todayFrom, writeForbidden } from '@/lib/inventory-http'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { undoD1InventoryAdjustment } from '@/lib/cloudflare/inventory'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { idempotencyError } from '@/lib/idempotency'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ id: string }> }

/**
 * POST /api/inventory/adjustments/[id]/undo?today= (#158/#121). Puts the item
 * back as it was before one "Used it" / "Throw away": status and amount
 * restored, the adjustment marked undone (kept as history). Only while nothing
 * else changed the item since, otherwise 409 `INVENTORY_UNDO_CONFLICT`.
 * Undoing an already undone change returns the item (200, `alreadyUndone`).
 * Parent or teen; paired device refused. Optional `Idempotency-Key`.
 */
export async function POST(request: NextRequest, context: Context) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'inventory')
    if (gate) return gate

    if (!canWriteInventory(auth.user.role)) return writeForbidden()

    const today = todayFrom(new URL(request.url).searchParams)
    if (today instanceof NextResponse) return today

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError

    const familyId = auth.user.family_id
    const { id } = await context.params
    try {
      const result = await undoD1InventoryAdjustment(
        {
          userId: auth.user.id,
          familyId,
          role: auth.user.role,
          generation: auth.payload.tv ?? 0,
        },
        id,
        today,
        key,
      )
      const response = NextResponse.json(result.body, {
        status: result.status,
        headers: result.replayed ? { 'Idempotency-Replayed': 'true' } : undefined,
      })
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    } catch (error) {
      if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
      throw error
    }
  } catch (err) {
    logRouteError('POST /api/inventory/adjustments/[id]/undo', err, getRequestId(request))
    return inventoryError(500, 'INTERNAL_ERROR', 'Internal server error')
  }
}
