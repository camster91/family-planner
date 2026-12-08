import { NextRequest } from 'next/server'
import { deviceError, deviceInternalError, killSwitch } from '@/lib/device-http'
import { isProfileDeviceWrite, isRouteId, openDeviceWrite } from '@/lib/device-writes'
import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'
import { getRequestId } from '@/lib/request-id'
import { runD1DeviceChore } from '@/lib/cloudflare/device-writes'
import { deviceJson } from '@/lib/device-http'

export const dynamic = 'force-dynamic'
/** How long after its own completion a tablet may undo it. */
const DEVICE_UNDO_WINDOW_MS = 2 * 60 * 1000

/**
 * POST /api/device/chores/:id/uncomplete { actingMemberId } + Idempotency-Key
 *
 * The Undo in the tablet's toast (#274). Narrower than the person route
 * (POST /api/chores/uncomplete): a tablet may only undo ITS OWN completion of
 * this chore, made in the last 2 minutes. The proof is this device's own
 * `device.member_action` / `chore_complete` audit row for the chore; a chore
 * another tablet, a person or an older tap completed is 403
 * `UNDO_NOT_ALLOWED`. Same gate as every tablet write (src/lib/device-writes.ts).
 * A chore a parent already checked stays done (409 `CHORE_ALREADY_VERIFIED`).
 * The reopen runs in `runD1DeviceChore` (src/lib/cloudflare/device-writes.ts). Audited as
 * `chore_undo`.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const opened = await openDeviceWrite(request, 'chores', { allowProfile: true })
    if (!opened.ok) return opened.response
    const { ctx } = opened
    const { id } = await params
    if (!isRouteId(id)) return deviceError(404, 'NOT_FOUND')
    const profileWrite = isProfileDeviceWrite(ctx) ? ctx : null
    const accountMember = 'member' in ctx ? ctx.member : null
    if (!profileWrite && Object.keys(ctx.body).some((k) => k !== 'actingMemberId')) return deviceError(400, 'VALIDATION_ERROR')

    const result = await runD1DeviceChore(ctx.actor, { kind: 'undo', choreId: id, memberId: profileWrite?.profileMemberId ?? accountMember!.id, profile: Boolean(profileWrite) }, ctx.key)
    return deviceJson(result.body, result.status, result.replayed ? { 'Idempotency-Replayed': 'true' } : {})
  } catch (error) {
    if (error instanceof HouseholdMemberIdentityConflict) return deviceError(409, 'IDENTITY_CONFLICT')
    return deviceInternalError('device.chore_undo', error, getRequestId(request))
  }
}
