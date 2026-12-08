import { ANALYTICS_SUMMARY_PROJECTION, ANALYTICS_WINDOW_DAYS } from "@/lib/analytics-summary-contract";
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { dayKeyFor, parseLocalZone } from '@/lib/local-day-key'
import { readD1Analytics } from '@/lib/cloudflare/analytics'

export const dynamic = 'force-dynamic'

const DAY_MS = 24 * 60 * 60 * 1000
// GET /api/analytics?tz=<IANA>|tzOffset=<minutes>
// Days (weekly trend, most active day, streak) are the viewer's local days
// (O-31: client local time, server UTC). Rates cover the last 90 days and never
// count a chore that is not due yet.
export async function GET(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const original = Object.freeze({ actorId: auth.user.id, familyId: auth.user.family_id,
      role: auth.user.role, generation: auth.payload.tv ?? 0 })
    const privateResponse = (response: NextResponse) => {
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    }
    const gate = await featureGate(original.familyId, 'analytics')
    if (gate) return privateResponse(gate)
    // Reads below may wait on the database. Renew feature access, then the
    // original principal after that wait, before returning either private
    // summary data or the household's size-limit result. This is a point-in-
    // time HTTP check, not membership/feature serialization or a DB snapshot.
    const reply = async (body: unknown, status = 200) => {
      const currentGate = await featureGate(original.familyId, 'analytics')
      const [current, refused] = await authenticateWithFamily(request)
      if (refused) return privateResponse(refused)
      if (current.user.id !== original.actorId || current.user.family_id !== original.familyId ||
        current.user.role !== original.role || (current.payload.tv ?? 0) !== original.generation)
        return privateResponse(NextResponse.json({ code: 'ANALYTICS_SCOPE_CHANGED',
          error: 'Your account or household changed. Reload progress.' }, { status: 409 }))
      if (currentGate) return privateResponse(currentGate)
      return privateResponse(NextResponse.json(body, { status }))
    }

    const query = new URL(request.url).searchParams
    if (query.has('projection') && (query.getAll('projection').length !== 1 || query.get('projection') !== ANALYTICS_SUMMARY_PROJECTION))
      return NextResponse.json({ error: 'Invalid analytics projection' }, { status: 400 })
    const summaryOnly = query.get('projection') === ANALYTICS_SUMMARY_PROJECTION
    // Without `tz`/`tzOffset` (older clients), UTC days as before.
    const zone = parseLocalZone(query)
    if (!zone) {
      return NextResponse.json({ error: 'Invalid time zone' }, { status: 400 })
    }
    const dayKey = dayKeyFor(zone)

    const familyId = original.familyId
    const now = new Date()
    const oneMonthAgo = new Date(now.getTime() - 30 * DAY_MS)
    // Bounded window: the last 90 days, never the future.
    const windowStart = new Date(now.getTime() - ANALYTICS_WINDOW_DAYS * DAY_MS)

    const native = await readD1Analytics(
      {
        userId: original.actorId,
        familyId: original.familyId,
        role: original.role,
        generation: original.generation,
      },
      { zone, summaryOnly, now },
    )
    return await reply(native.body, native.status)

    // Parallel queries for efficiency
    // One lookahead row distinguishes a complete exactly-at-cap collection
    // from a truncated one. Never turn an incomplete compact read into totals.
    // Legacy requests retain their established cap/body pending compatibility work.
    // Completed chores by the viewer's local day.
    // Weekly completion data: the last 7 local days, today last.
    // Member participation
    // Count each bounded chore once; do not rescan the full window for each
    // member. Unassigned/former-member chores still count in family totals.
    // Family statistics
    // Most active (local) weekday over the last 30 days
    // Streak: consecutive local days with a completion, ending today or
    // yesterday (today may not be done yet).
    // Top performers — sort by completed chores
    // Weekly completion: chores due in the last 7 local days (today included)
    // that are done. Matches the "this week" ring on the analytics page.
    // Members for the page's list. XP, level and streaks only when the family
    // has Points & streaks on (#248); otherwise just completion counts.
    // Difficulty distribution
    // An activity's scalar actor can outlive their household membership. Never
    // traverse that relation without a separate current-household predicate.
    // The legacy collection has at most ten rows; compact reads skip it entirely.
  } catch (error) {
    logRouteError('GET /api/analytics', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
