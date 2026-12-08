import { NextRequest } from 'next/server'
import { deviceError, deviceInternalError, killSwitch } from '@/lib/device-http'
import { isRouteId, openDeviceWrite } from '@/lib/device-writes'
import { getRequestId } from '@/lib/request-id'
import { deviceQueueOwner, queueOwnerMatches } from '@/lib/queue-owner-server'
import { runD1DeviceListCheck } from '@/lib/cloudflare/device-writes'
import { deviceJson } from '@/lib/device-http'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/device/lists/items/:id { checked, actingMemberId } + Idempotency-Key
 *
 * Grocery tick/untick from a paired tablet (#274, SHARED_DEVICE.md §9.2).
 * Gate: src/lib/device-writes.ts (kill switch, device cookie, household
 * opt-in, `lists` feature, key, household member). The write is the person
 * route's own `updateListItemAndNoteTick`: explicit desired state, last write
 * wins, a no-op keeps the original attribution. `checked_by` is the member
 * picked with "Who's this?". Only items of the household's grocery/shopping
 * lists (the ones the tablet shows); anything else, foreign or missing, is the
 * same 404. Responds with `{ item: { id, checked } }` only: no notes or price.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const opened = await openDeviceWrite(request, 'lists')
    if (!opened.ok) return opened.response
    const { ctx } = opened
    if (!queueOwnerMatches(request, deviceQueueOwner(ctx.actor))) return deviceError(409, 'QUEUE_OWNER_CHANGED')
    const { id } = await params
    if (!isRouteId(id)) return deviceError(404, 'NOT_FOUND')
    const { checked } = ctx.body
    if (typeof checked !== 'boolean' || Object.keys(ctx.body).some((k) => k !== 'checked' && k !== 'actingMemberId')) {
      return deviceError(400, 'VALIDATION_ERROR', { message: 'Send `checked` (true or false) and `actingMemberId`.' })
    }

    const result = await runD1DeviceListCheck(ctx.actor, { itemId: id, checked, memberId: ctx.member.id }, ctx.key)
    return deviceJson(result.body, result.status, result.replayed ? { 'Idempotency-Replayed': 'true' } : {})
  } catch (error) {
    return deviceInternalError('device.list_item_check', error, getRequestId(request))
  }
}
