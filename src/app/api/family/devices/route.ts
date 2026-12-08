import { NextRequest } from 'next/server'
import { deviceClock, deviceInternalError, deviceJson, killSwitch } from '@/lib/device-http'
import { requireDeviceManager } from '@/lib/device-route'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

/**
 * GET /api/family/devices — the household's shared tablets (parent only).
 * Opening the list also prunes this household's old pairings and audit rows
 * (SHARED_DEVICE.md §3 notes); there is no scheduled job.
 */
export async function GET(request: NextRequest) {
  const off = killSwitch()
  if (off) return off
  try {
    const manager = await requireDeviceManager(request)
    if (!manager.ok) return manager.response
    const { familyId } = manager
    const now = deviceClock.now()
    const { readD1DeviceList } = await import('@/lib/cloudflare/device-list')
    return deviceJson(await readD1DeviceList(manager,now))
  } catch (error) {
    return deviceInternalError('family_devices.list', error, getRequestId(request))
  }
}
