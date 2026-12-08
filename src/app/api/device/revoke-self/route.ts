import { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { deviceClock, deviceError, deviceInternalError, deviceJson, killSwitch, rateLimited } from '@/lib/device-http'
import { authenticateDevice, requireElevation } from '@/lib/device-route'
import { clearDeviceCookies } from '@/lib/device-session'
import { getRequestId } from '@/lib/request-id'

/**
 * POST /api/device/revoke-self: an elevated parent removes THIS tablet
 * (SHARED_DEVICE.md §6.4, §8). Cookies are cleared in the response.
 */
export async function POST(request: NextRequest) {
  const off = killSwitch()
  if (off) return off
  try {
    const auth = await authenticateDevice(request)
    if (!auth.ok) return auth.response
    const elevated = await requireElevation(request, auth)
    if (!elevated.ok) return elevated.response
    const { actor } = elevated

    const limit = await checkRateLimit(`device-revoke:${actor.parentId}`, 30, 60 * 60 * 1000)
    if (!limit.allowed) return rateLimited(limit)

    const { manageD1Device } = await import('@/lib/cloudflare/device-management')
    const result = await manageD1Device({kind:'device',actor,header:request.headers.get('x-device-elevation')},{kind:'revoke',id:actor.deviceId,reason:'parent'},deviceClock.now())
    if (result.code) {
      const response=deviceError(result.status,result.code,{message:result.message})
      if (result.code==='DEVICE_REVOKED'||result.code==='DEVICE_SESSION_INVALID') clearDeviceCookies(response)
      return response
    }
    const response=deviceJson({status:'revoked'});clearDeviceCookies(response);return response
  } catch (error) {
    return deviceInternalError('device.revoke_self', error, getRequestId(request))
  }
}
