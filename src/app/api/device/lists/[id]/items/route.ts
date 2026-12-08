import { NextRequest } from 'next/server'
import { deviceError, deviceInternalError, killSwitch } from '@/lib/device-http'
import { isRouteId, openDeviceWrite } from '@/lib/device-writes'
import { getRequestId } from '@/lib/request-id'
import { deviceQueueOwner, queueOwnerMatches } from '@/lib/queue-owner-server'
import { runD1DeviceListAdd } from '@/lib/cloudflare/device-writes'
import { deviceJson } from '@/lib/device-http'

export const dynamic = 'force-dynamic'
const DEVICE_ITEM_MAX_CHARS = 200

/**
 * POST /api/device/lists/:id/items { content, actingMemberId } + Idempotency-Key
 *
 * Grocery quick add from a paired tablet (#274, SHARED_DEVICE.md §9.2): an
 * existing grocery/shopping list of the household, `content` 1–200 characters,
 * quantity 1, no notes, price or ingredient. `added_by` is the member picked
 * with "Who's this?". The write is the person route's `createListItem`.
 * A foreign, missing or non-grocery list is the same 404.
 * Responds `201 { item: { id, content, quantity, listId } }`.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const opened = await openDeviceWrite(request, 'lists')
    if (!opened.ok) return opened.response
    const { ctx } = opened
    if (!queueOwnerMatches(request, deviceQueueOwner(ctx.actor))) return deviceError(409, 'QUEUE_OWNER_CHANGED')
    const { id: listId } = await params
    if (!isRouteId(listId)) return deviceError(404, 'NOT_FOUND')
    const raw = ctx.body.content
    const content = typeof raw === 'string' ? raw.trim() : ''
    if (
      !content ||
      content.length > DEVICE_ITEM_MAX_CHARS ||
      Object.keys(ctx.body).some((k) => k !== 'content' && k !== 'actingMemberId')
    ) {
      return deviceError(400, 'VALIDATION_ERROR', { message: `Use 1 to ${DEVICE_ITEM_MAX_CHARS} characters.` })
    }

    const result = await runD1DeviceListAdd(ctx.actor, { listId, content, memberId: ctx.member.id }, ctx.key)
    return deviceJson(result.body, result.status, result.replayed ? { 'Idempotency-Replayed': 'true' } : {})
  } catch (error) {
    return deviceInternalError('device.list_item_add', error, getRequestId(request))
  }
}
