import { NextRequest } from 'next/server'
import { deviceError, deviceInternalError, deviceJson, killSwitch } from '@/lib/device-http'
import { requireDeviceManager } from '@/lib/device-route'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

/**
 * GET /api/family/devices/:id/events?cursor — recent audit rows for one tablet
 * (parent only), 50 per page, newest first. Metadata carries fixed keys only.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const manager = await requireDeviceManager(request)
    if (!manager.ok) return manager.response
    const { id } = await params
    const { familyId } = manager

    const { readD1DeviceEvents } = await import('@/lib/cloudflare/device-management')
    const result = await readD1DeviceEvents(manager,id,request.nextUrl.searchParams.get('cursor'))
    return result.body ? deviceJson(result.body) : deviceError(result.status,result.code!,{message:result.message})
  } catch (error) {
    return deviceInternalError('family_devices.events', error, getRequestId(request))
  }
}
