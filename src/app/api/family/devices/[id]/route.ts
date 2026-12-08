import { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { normaliseLabel } from '@/lib/device-pairing'
import {
  deviceClock,
  deviceError,
  deviceInternalError,
  deviceJson,
  killSwitch,
  rateLimited,
  readJson,
} from '@/lib/device-http'
import { requireDeviceManager } from '@/lib/device-route'
import { getRequestId } from '@/lib/request-id'

/** PATCH /api/family/devices/:id { label } — rename a household tablet (parent only). */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const manager = await requireDeviceManager(request)
    if (!manager.ok) return manager.response
    const { id } = await params
    const { familyId, userId } = manager

    const body = (await readJson(request)) as { label?: unknown } | undefined
    const label = normaliseLabel(body?.label)
    if (!label) return deviceError(400, 'VALIDATION_ERROR', { message: 'Label must be 1 to 40 characters.' })

    const limit = await checkRateLimit(`device-revoke:${userId}`, 30, 60 * 60 * 1000)
    if (!limit.allowed) return rateLimited(limit)

    // Foreign and missing ids are the same 404.
    const { manageD1Device } = await import('@/lib/cloudflare/device-management')
    const result = await manageD1Device({kind:'person',actor:manager},{kind:'rename',id,label},deviceClock.now())
    return result.body ? deviceJson(result.body) : deviceError(result.status,result.code!,{message:result.message})
    // The rename and its household audit row (#285) commit together; nothing
    // is recorded when the label did not change or the tablet was removed meanwhile.
    // The label is re-read under a row lock so concurrent renames serialise
    // and each audit row names the label it actually replaced.
  } catch (error) {
    return deviceInternalError('family_devices.rename', error, getRequestId(request))
  }
}
