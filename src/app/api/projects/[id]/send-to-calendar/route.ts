import { PROJECT_CALENDAR_SUMMARY_MODE } from "@/lib/project-calendar-response";
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { DEFAULT_FAMILY_TIMEZONE, isValidTimeZone } from '@/lib/calendar-import/timezone'
import { sendD1ProjectToCalendar } from '@/lib/cloudflare/notes-projects'

export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ id: string }>
}

// POST — Create calendar events from incomplete project tasks.
// Each incomplete task with a due_date becomes an all-day event on that
// calendar day. Optional body: `{ timeZone }` (the caller's IANA zone);
// otherwise the household default zone is used. responseMode: summary-v1
// returns a versioned count-only result; missing mode keeps the legacy events array.
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    const { id: projectId } = await context.params

    if (!projectId) {
      return NextResponse.json(
        { error: 'Project ID is required' },
        { status: 400 }
      )
    }

    // The body is optional; an unknown or missing zone falls back to the default.
    let summaryMode = false
    let unsupportedResponse = false
    let timeZone = DEFAULT_FAMILY_TIMEZONE
    try {
      const body = await request.json()
      if (body && typeof body === 'object' && 'responseMode' in body) {
        summaryMode = body.responseMode === PROJECT_CALENDAR_SUMMARY_MODE
        unsupportedResponse = !summaryMode
      }
      const requested = body && typeof body === 'object' ? (body as { timeZone?: unknown }).timeZone : undefined
      if (typeof requested === 'string' && isValidTimeZone(requested)) timeZone = requested
    } catch {
      // No or invalid JSON body: keep the default zone.
    }

    if (unsupportedResponse) return NextResponse.json({
      code: 'PROJECT_CALENDAR_RESPONSE_UNSUPPORTED', error: 'Refresh this app before sending project tasks.',
    }, { status: 400 })

    const result = await sendD1ProjectToCalendar({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, projectId, timeZone, summaryMode)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // Verify the project exists and belongs to the user's family
    // Read what is already sent and create the rest under a lock on the
    // project row, in one transaction, so concurrent sends cannot both create
    // the same events.
  } catch (error) {
    logRouteError('POST /api/projects/[id]/send-to-calendar', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
