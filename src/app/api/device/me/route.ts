import { readD1DeviceMe } from '@/lib/cloudflare/device-me'
import { NextRequest } from 'next/server'
import { deviceClock, deviceError, deviceInternalError, deviceJson, killSwitch } from '@/lib/device-http'
import { authenticateDevice } from '@/lib/device-route'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

/**
 * GET /api/device/me (SHARED_DEVICE.md §9.1): the device's own identity, the
 * household name, four feature booleans, the parents who can elevate and
 * whether the household turned tablet writes on (#274).
 * Names only: no email, age, avatar, role, XP or PIN material.
 */
export async function GET(request: NextRequest) {
  const off = killSwitch()
  if (off) return off
  try {
    const auth = await authenticateDevice(request)
    if (!auth.ok) return auth.response
    const { actor, device } = auth
    const now = deviceClock.now()
    const result = await readD1DeviceMe(actor, now)
    return result.body ? deviceJson(result.body) : deviceError(result.status as 401 | 503, result.code!)
  } catch (error) {
    return deviceInternalError('device.me', error, getRequestId(request))
  }
}
