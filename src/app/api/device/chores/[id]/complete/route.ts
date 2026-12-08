import { NextRequest } from 'next/server'
import { deviceError, deviceInternalError, killSwitch } from '@/lib/device-http'
import { isProfileDeviceWrite, isRouteId, openDeviceWrite } from '@/lib/device-writes'
import { getRequestId } from '@/lib/request-id'

import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'
import { RoutineOccurrenceUnavailableError } from '@/lib/routine-occurrence-policy'
import { runD1DeviceChore } from '@/lib/cloudflare/device-writes'
import { deviceJson } from '@/lib/device-http'

export const dynamic = 'force-dynamic'

/**
 * POST /api/device/chores/:id/complete { actingMemberId } + Idempotency-Key
 *
 * Chore complete from a paired tablet (#274, O-4, SHARED_DEVICE.md §9.2).
 * Gate: src/lib/device-writes.ts (kill switch, device cookie, household
 * opt-in, `chores` feature, key, household member). Then:
 *
 * - a chore of the device's household (foreign and missing are the same 404);
 * - due today (its date is "today" in some zone right now, since the server
 *   cannot know the tablet's zone), else 409 `CHORE_NOT_DUE_TODAY`;
 * - the person route's own `completeChore`: status `completed` (waiting for a
 *   parent's check, the verify flow is unchanged), no photo, no XP; the
 *   activity row names the member picked with "Who's this?".
 *
 * Responds `{ chore: { id, status }, alreadyCompleted }`, never points or XP.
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

    const result = await runD1DeviceChore(ctx.actor, { kind: 'complete', choreId: id, memberId: profileWrite?.profileMemberId ?? accountMember!.id, profile: Boolean(profileWrite) }, ctx.key)
    return deviceJson(result.body, result.status, result.replayed ? { 'Idempotency-Replayed': 'true' } : {})
  } catch (error) {
    if (error instanceof RoutineOccurrenceUnavailableError) return deviceError(409, 'CHORE_ROUTINE_INACTIVE')
    if (error instanceof HouseholdMemberIdentityConflict) return deviceError(409, 'IDENTITY_CONFLICT')
    return deviceInternalError('device.chore_complete', error, getRequestId(request))
  }
}
