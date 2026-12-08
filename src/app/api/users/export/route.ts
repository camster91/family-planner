import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { readD1UserExport } from '@/lib/cloudflare/user-export'

export const dynamic = 'force-dynamic'

// GET - Export all data for the current user (GDPR Article 20 — data portability)
// Returns a JSON document containing:
// - User profile (no password)
// - Family info
// - All chores they created or are assigned to
// - All lists they created
// - All messages they sent
// - All events they created
// - All rewards they created or claimed
// - All notifications addressed to them, and their notification preferences
//   (#286: `notificationPreferences`, also the notify_* columns on `user`)
//   and quiet hours (#141: `quietHours`, also the quiet_hours_* columns)
// - All activities they performed
// - The household's meal plan (FamilyMeal, ADR-0007) and recipes
// - The household's food inventory (InventoryItem, #263), including used-up
//   and thrown-away items, and its consume/discard history
//   (InventoryAdjustment, #158/#121)
// - The household's grocery store-section choices and shopping trips (#273)
// - Household audit history (#285) from the last 12 months: every row for a
//   parent (the audience of Settings -> Recent changes); for a teen or child
//   only the rows where they are the actor (e.g. joining the household)
// - The household's beta usage counts (#287): the on/off switch
//   (`family.beta_metrics_enabled`) and every stored count (`betaMetrics`,
//   day, metric name and count only; nothing about a person)
// - The frozen legacy MealPlan/ShoppingList tables while they exist, plus the
//   ADR-0007 backfill job summaries that archive legacy rows the backfill
//   skipped (MEALS_AND_GROCERIES.md §6), so no archived row is lost when the
//   legacy tables are later dropped
// - The caller's own rows in per-person domains, current household only (no
//   family_id, never another household's rows), with the role rules of the
//   matching GET route and never a secret:
//   `allowances` (paid to them; for a parent also those they gave),
//   `wishlistItems` (they asked for), `sickDays` and `medications` (about them),
//   `emergencyContacts` (their own card), `anniversaries` (about them or added
//   by them), `pickups` (assigned to or added by them), `pinnedNotes` (they
//   wrote), `choreAssignments` (assigned to, completed or approved by them; no
//   idempotency key), `uploads` (metadata of photos they uploaded, no bytes),
//   `handoffs` (they created; never the share token), `pushSubscriptions`
//   (registration dates only: no endpoint, no keys). Parent-only:
//   `familyLocations` (their own saved places), `budgetCategories` (they
//   created), `calendarConnections` (their own; no tokens or sync cursor).
//   Parent or teen: `calendarSubscriptions` (they added; no feed URL, no
//   caching headers).
export async function GET(request: NextRequest) {
  try {
    const [payload, error] = await authenticateRequest(request)
    if (error) return error

    const userId = payload.userId

    const result = await readD1UserExport({ userId, generation: payload.tv ?? 0 })
    if (result.status !== 200) return NextResponse.json(result.body, { status: result.status })
    return new NextResponse(JSON.stringify(result.body, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="family-planner-export-${userId}-${Date.now()}.json"`,
      },
    })

    // Household and role for the per-person domains below: each of them is
    // filtered on the caller's current household as well as their own
    // columns, so rows left behind in a previous household never leak.
    // Fetch all data in parallel
  } catch (error) {
    logRouteError('GET /api/users/export', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
