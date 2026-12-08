import { NextRequest } from 'next/server'
import { z } from 'zod'
import {
  deviceClock,
  deviceEmpty,
  deviceError,
  deviceInternalError,
  killSwitch,
  readJson,
} from '@/lib/device-http'
import { authenticateDevice } from '@/lib/device-route'
import {
  DEVICE_ELEVATION_HEADER,
  elevationHeaderMatches,
  endElevation
} from '@/lib/device-session'
import { getRequestId } from '@/lib/request-id'
const MIN = 60 * 1000
// SHARED_DEVICE.md §11. All failure-only: checked before, counted on failure.
const LOCK_MS = 60 * MIN


const bodySchema = z.object({
  userId: z.string().min(1).max(64),
  method: z.enum(['pin', 'password']),
  secret: z.string().min(1).max(200),
})

/**
 * POST /api/device/elevation (SHARED_DEVICE.md §6.2). A parent of the
 * device's household proves identity with their tablet PIN or account
 * password. Unknown, foreign, non-parent and wrong-secret attempts all return
 * the same 401 after a bcrypt compare.
 *
 * Account-scoped counters (`device-elev-fail-acct:`, `login-fail:`) and the PIN
 * lock only move for a real parent of THIS household, so a tablet cannot lock
 * out a parent of another household by guessing with their id.
 */
export async function POST(request: NextRequest) {
  const off = killSwitch()
  if (off) return off
  try {
    const auth = await authenticateDevice(request)
    if (!auth.ok) return auth.response
    const { deviceId, familyId } = auth.actor
    const now = deviceClock.now()

    const parsed = bodySchema.safeParse(await readJson(request))
    if (!parsed.success) return deviceError(400, 'VALIDATION_ERROR')
    const { userId, method, secret } = parsed.data
    const { enterD1DeviceElevation } = await import('@/lib/cloudflare/device-credentials-entry')
    const { deviceParentReply } = await import('@/lib/cloudflare/device-parent-http')
    return deviceParentReply(await enterD1DeviceElevation(auth.actor,parsed.data,now))
    // Always one bcrypt compare (dummy hash when there is nothing to compare).
  } catch (error) {
    return deviceInternalError('device.elevation_start', error, getRequestId(request))
  }
}

/** DELETE /api/device/elevation: end this device's elevation. Idempotent 204. */
export async function DELETE(request: NextRequest) {
  const off = killSwitch()
  if (off) return off
  try {
    const auth = await authenticateDevice(request)
    if (!auth.ok) return auth.response
    if (elevationHeaderMatches(auth.device, request.headers.get(DEVICE_ELEVATION_HEADER))) {
      await endElevation(auth.device, 'exit')
    }
    return deviceEmpty(204)
  } catch (error) {
    return deviceInternalError('device.elevation_end', error, getRequestId(request))
  }
}
