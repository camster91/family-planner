import { transitionD1AccountChore } from "@/lib/cloudflare/chore-state";
import { choreJson } from "@/lib/chore-json";
import { NextRequest } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { uncompleteChoreSchema } from '@/lib/validations'
import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
export const dynamic = 'force-dynamic'

/**
 * POST /api/chores/uncomplete — Undo for a chore tick (#268, #269 "undo over
 * confirm"). Puts a `completed` chore back to `pending`.
 *
 * - Parent, or the chore's assignee. A sibling cannot reopen someone else's chore.
 * - Only from `completed` (done, waiting for a parent to check). A `verified`
 *   chore has had its XP awarded by a parent, so it is 409
 *   `CHORE_ALREADY_VERIFIED` and nothing changes.
 * - Already open: a no-op success (`alreadyOpen: true`), so a repeated Undo is safe.
 * - Completing a legacy recurring one-off (no series) created the next
 *   occurrence and stored its id in `successor_id`; Undo removes exactly that
 *   row while it is still pending, so completing again does not create a
 *   duplicate. Series occurrences are deduplicated by (recurrence_id,
 *   due_date) and are left alone. A chore completed before `successor_id`
 *   existed has none, and Undo removes nothing.
 * - If a parent verifies between the check above and the update, the update
 *   loses and the route re-reads the row: 409, never a false success.
 */
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return choreJson({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = uncompleteChoreSchema.safeParse(body)
    if (!parsed.success) {
      return choreJson({ error: parsed.error.issues[0].message }, { status: 400 })
    }
    const { choreId } = parsed.data

    const result = await transitionD1AccountChore({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }, { kind: 'undo', choreId })
    return choreJson(result.body, { status: result.status })
  } catch (error) {
    if (error instanceof HouseholdMemberIdentityConflict) return choreJson({ error: error.message, code: 'IDENTITY_CONFLICT' }, { status: 409 })
    logRouteError('POST /api/chores/uncomplete', error, getRequestId(request))
    return choreJson({ error: 'Internal server error' }, { status: 500 })
  }
}
