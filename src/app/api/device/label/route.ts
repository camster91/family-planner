import { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { normaliseLabel } from '@/lib/device-pairing'
import { deviceClock, deviceError, deviceInternalError, deviceJson, killSwitch, rateLimited, readJson } from '@/lib/device-http'
import { authenticateDevice, requireElevation } from '@/lib/device-route'
import { clearDeviceCookies } from '@/lib/device-session'
import { getRequestId } from '@/lib/request-id'

/** PATCH /api/device/label { label }: an elevated parent renames THIS tablet. */
export async function PATCH(request: NextRequest) {
  const off = killSwitch()
  if (off) return off
  try {
    const auth = await authenticateDevice(request)
    if (!auth.ok) return auth.response
    const elevated = await requireElevation(request, auth)
    if (!elevated.ok) return elevated.response
    const { actor } = elevated

    const body = (await readJson(request)) as { label?: unknown } | undefined
    const label = normaliseLabel(body?.label)
    if (!label) return deviceError(400, 'VALIDATION_ERROR', { message: 'Label must be 1 to 40 characters.' })

    const limit = await checkRateLimit(`device-revoke:${actor.parentId}`, 30, 60 * 60 * 1000)
    if (!limit.allowed) return rateLimited(limit)

    const { manageD1Device } = await import('@/lib/cloudflare/device-management')
    const result = await manageD1Device({kind:'device',actor,header:request.headers.get('x-device-elevation')},{kind:'rename',id:actor.deviceId,label},deviceClock.now())
    if (result.code) {
      const response=deviceError(result.status,result.code,{message:result.message})
      if (result.code==='DEVICE_REVOKED'||result.code==='DEVICE_SESSION_INVALID') clearDeviceCookies(response)
      return response
    }
    return deviceJson({device:{id:actor.deviceId,label}})

    // The rename and its household audit row (#285) commit together.
  } catch (error) {
    return deviceInternalError('device.label', error, getRequestId(request))
  }
}
