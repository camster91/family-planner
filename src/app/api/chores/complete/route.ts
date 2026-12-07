import { storageBackend } from "@/lib/storage-backend";
import { transitionD1AccountChore } from "@/lib/cloudflare/chore-state";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { recordBetaMetric } from "@/lib/beta-metrics";
import { choreJson } from "@/lib/chore-json";
import { prisma } from '@/lib/prisma'
import { NextRequest } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { completeChoreSchema } from '@/lib/validations'
import { resolveChorePhotoForWrite } from '@/lib/chore-photos'
import {
  COMPLETABLE_CHORE_SELECT,
  ChoreCompletionPreconditionFailed,
  completeChore,
  completionPreconditionBody,
} from '@/lib/chore-complete'
import { apiError, logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { profileChoreLegacyWriteRefusal } from '@/lib/chore-profile'
import { idempotencyError, readIdempotencyKey, withIdempotency, type EffectResult } from '@/lib/idempotency'
import { personQueueOwner, queueOwnerMatches } from '@/lib/queue-owner-server'
import { QUEUE_OWNER_HEADER } from '@/lib/queue-owner-contract'

import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'
import { RoutineOccurrenceUnavailableError } from '@/lib/routine-occurrence-policy'

export const dynamic = 'force-dynamic'

/** Idempotency action name (#162); part of the stored request hash. */
export const CHORE_COMPLETE_ACTION = 'chore.complete'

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

    if (storageBackend() === "d1") {
      const result = await transitionD1AccountChore({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }, { kind: 'complete', choreId, photoUrl, expected, key, input: parsed.data })
      if (result.completed) await recordBetaMetric(prisma!, auth.user.family_id, 'chore_completed', { now: result.completedAt })
      return choreJson(result.body, { status: result.status, headers: result.replayed ? { 'Idempotency-Replayed': 'true' } : undefined })
    }

    const response = await withIdempotency(
      prisma!,
      key,
      { scope: `user:${auth.user.id}`, familyId: auth.user.family_id, userId: auth.user.id, action: CHORE_COMPLETE_ACTION },
      parsed.data,
      async (): Promise<EffectResult> => {
        const chore = await prisma!.chore.findUnique({ where: { id: choreId }, select: COMPLETABLE_CHORE_SELECT })
        if (!chore) return { status: 404, body: { error: 'Chore not found' } }
        if (chore.family_id !== auth.user.family_id) return { status: 403, body: { error: 'Forbidden' } }
        if (chore.assigned_to === null && chore.assigned_member_id != null) return { status: 409, body: profileChoreLegacyWriteRefusal() }

        // D3 (#102): a completion photo must be an upload owned by the caller's
        // family. Checked before the transaction so a bad photo changes nothing.
        const photo = await resolveChorePhotoForWrite(auth.user.family_id, photoUrl, chore.photo_url)
        if (!photo.ok) return { status: 400, body: { error: photo.error } }

        try {
          const completed = await completeChore(prisma!, chore, { id: auth.user.id, name: auth.user.name }, { photoValue: photo.value, expected })
          return completed
            ? { status: 200, body: { success: true, choreId } }
            : { status: 200, body: { success: true, alreadyCompleted: true } }
        } catch (cause) {
          // Nothing was written; the in-progress receipt is released so the
          // refusal is not stored (the same key may be retried after a fix).
          if (cause instanceof ChoreCompletionPreconditionFailed) return { status: 409, body: completionPreconditionBody(cause.code) }
          throw cause
        }
      },
    )
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    if (error instanceof RoutineOccurrenceUnavailableError) return choreJson({ error: { code: error.code, message: error.message } }, { status: 409, headers: NO_STORE })
    if (error instanceof HouseholdMemberIdentityConflict) return choreJson({ error: error.message, code: 'IDENTITY_CONFLICT' }, { status: 409 })
    logRouteError('POST /api/chores/complete', error, getRequestId(request))
    return choreJson({ error: 'Internal server error' }, { status: 500 })
  }
}
