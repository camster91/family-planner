import { transitionD1AccountChore } from "@/lib/cloudflare/chore-state";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { recordBetaMetric } from "@/lib/beta-metrics";
import { choreJson } from "@/lib/chore-json";
import { NextRequest } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { completeChoreSchema } from '@/lib/validations'
import { apiError, logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { personQueueOwner, queueOwnerMatches } from '@/lib/queue-owner-server'
import { QUEUE_OWNER_HEADER } from '@/lib/queue-owner-contract'

import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'
import { RoutineOccurrenceUnavailableError } from '@/lib/routine-occurrence-policy'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * POST /api/chores/complete. PostgreSQL uses `completeChore`, shared with
 * the paired tablet. The D1 account adapter preserves its open-state, repeat
 * no-op and recurrence rules in one native batch. Device credentials retain
 * their separate protocol; only a parent's verification awards XP.
 *
 * Offline replay (#162, OFFLINE_SYNC.md "chore.complete"): an optional
 * `Idempotency-Key` makes a retry replay the first answer (stored receipt,
 * `Idempotency-Replayed: true`) instead of completing twice. A queued tick
 * also sends `expected` (the assignee and completion epoch it saw); a chore
 * reassigned, undone or sent back since is refused with 409
 * CHORE_REASSIGNED / CHORE_CHANGED_SINCE_QUEUED, which the queue treats as
 * final. A deleted chore is 404, also final.
 */
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    if ((key || request.headers.has(QUEUE_OWNER_HEADER)) && !queueOwnerMatches(request, personQueueOwner(request, auth.payload))) {
      return apiError(409, 'QUEUE_OWNER_CHANGED', 'Saved changes need a current compatible session. Keep them and review recovery before retrying.', {
        requestId: getRequestId(request),
        shape: 'nested',
        headers: NO_STORE,
      })
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return choreJson({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = completeChoreSchema.safeParse(body)
    if (!parsed.success) {
      return choreJson({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { choreId, photoUrl, expected } = parsed.data

    const result = await transitionD1AccountChore({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }, { kind: 'complete', choreId, photoUrl, expected, key, input: parsed.data })
    if (result.completed) await recordBetaMetric(auth.user.family_id, 'chore_completed', { now: result.completedAt })
    return choreJson(result.body, { status: result.status, headers: result.replayed ? { 'Idempotency-Replayed': 'true' } : undefined })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    if (error instanceof RoutineOccurrenceUnavailableError) return choreJson({ error: { code: error.code, message: error.message } }, { status: 409, headers: NO_STORE })
    if (error instanceof HouseholdMemberIdentityConflict) return choreJson({ error: error.message, code: 'IDENTITY_CONFLICT' }, { status: 409 })
    logRouteError('POST /api/chores/complete', error, getRequestId(request))
    return choreJson({ error: 'Internal server error' }, { status: 500 })
  }
}
