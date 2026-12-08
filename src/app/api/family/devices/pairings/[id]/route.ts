import { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { writeDeviceAudit } from '@/lib/device-audit'
import { cancelPairing } from '@/lib/device-pairing'
import {
  deviceClock,
  deviceEmpty,
  deviceError,
  deviceInternalError,
  deviceJson,
  killSwitch,
  rateLimited,
} from '@/lib/device-http'
import { requireDeviceManager } from '@/lib/device-route'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

/**
 * GET /api/family/devices/pairings/:id — the parent's dialog polls this. Never
 * returns the code or the confirmation digits. `replaces` is null unless the
 * pairing replaces a tablet, then `{ deviceId, removed }`.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const manager = await requireDeviceManager(request)
    if (!manager.ok) return manager.response
    const { id } = await params

    const limit = await checkRateLimit(`device-pair-poll:${manager.userId}`, 300, 10 * 60 * 1000)
    if (!limit.allowed) return rateLimited(limit)

    const { readD1ParentPairing } = await import('@/lib/cloudflare/device-pairing')
    const result = await readD1ParentPairing(manager,id,deviceClock.now())
    return result ? deviceJson(result) : deviceError(404,'NOT_FOUND')
    // "Replace": report the old tablet's state from the database, so the
    // dialog says it was removed only when it really was (§7).
  } catch (error) {
    return deviceInternalError('family_devices.pairing_get', error, getRequestId(request))
  }
}

/** DELETE /api/family/devices/pairings/:id — cancel ("This isn't my tablet"). Idempotent 204. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const manager = await requireDeviceManager(request)
    if (!manager.ok) return manager.response
    const { id } = await params

    const result = await cancelPairing({ pairingId: id, familyId: manager.familyId, userId: manager.userId, generation: manager.generation, now: deviceClock.now() })
    if (!result.found) return deviceError(404, 'NOT_FOUND')
    if (result.cancelledNow) {
      await writeDeviceAudit({
        familyId: manager.familyId,
        actorUserId: manager.userId,
        type: 'device.pairing_cancelled',
        metadata: { pairingId: id, reason: 'parent' },
      })
    }
    return deviceEmpty(204)
  } catch (error) {
    return deviceInternalError('family_devices.pairing_cancel', error, getRequestId(request))
  }
}
