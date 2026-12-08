import { choreNotificationDestination } from "@/lib/notification-destination";
import { checkD1Chore } from "@/lib/cloudflare/chore-check";
import { renewChoreCheckOwner } from "@/lib/chore-check-owner";
import type { ChoreCheckOwner } from "@/lib/chore-check-command-shared";
import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body";
import { choreCheckCommandsEnabled, choreCheckCommandSchema, choreCheckOwnerMatches } from "@/lib/chore-check-command";
import type { ChoreCheckCommand } from "@/lib/chore-check-command-shared";
import { choreJson } from "@/lib/chore-json";
import { NextRequest } from 'next/server'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { notificationServiceServer } from '@/lib/notifications-server'
import { verifyChoreSchema } from '@/lib/validations'
import { isGamificationOn } from '@/lib/gamification-visibility'
import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'
import { recordBetaMetric } from '@/lib/beta-metrics'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

/**
 * POST /api/chores/verify — a parent checks a chore a child marked done.
 *
 * Body: `{ choreId, decision?: 'approve' | 'reject', verificationNotes? }`.
 * - `approve` (the default, so older clients sending only `choreId` still work):
 *   `completed` → `verified`, awards XP. Re-verifying is an idempotent success.
 * - `reject`: `completed` → `pending` (the child can tick it again), the note is
 *   stored in `verified_notes` and sent to the child. A chore that is already
 *   verified is 409 `CHORE_ALREADY_VERIFIED`; an open chore is a no-op success.
 *
 * Every response carries `chore` (id, status, photo_verified, verified_at,
 * verified_notes, completed_at) so the page can show the server's state.
 */
export async function handleChoreCheckRequest(request: NextRequest, mode: "legacy" | "owned" = "legacy") {
  const scope: { owner: ChoreCheckOwner | null } = { owner: null }
  const response = await performChoreCheckRequest(request, mode, scope)
  if (mode === "owned" && scope.owner) {
    const available = await renewChoreCheckOwner(scope.owner).catch(() => false)
    if (!available) return choreJson({ error: 'Your account or household changed. Review the chore again.', code: 'CHORE_CHECK_OWNER_CHANGED' }, { status: 409 })
  }
  return response
}
async function performChoreCheckRequest(request: NextRequest, mode: "legacy" | "owned", scope: { owner: ChoreCheckOwner | null }) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    // Only parents can verify chores
    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    if (mode === "owned" && !choreCheckCommandsEnabled()) return choreJson({ error: 'Chore check commands are unavailable', code: 'CHORE_CHECK_UNAVAILABLE' }, { status: 503 })
    let body: unknown
    try {
      body = mode === "owned" ? await readBoundedJson(request, 8192) : await request.json()
    } catch (error) {
      return choreJson({ error: 'Invalid JSON' }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 })
    }
    let originalCommand: ChoreCheckCommand | null = null
    if (mode === "owned") {
      const command = choreCheckCommandSchema.safeParse(body)
      if (!command.success) return choreJson({ error: 'Invalid chore check command', code: 'CHORE_CHECK_INVALID' }, { status: 400 })
      if (!choreCheckOwnerMatches(command.data.owner, { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, tokenVersion: auth.payload.tv ?? 0 }))
        return choreJson({ error: 'Your account or household changed. Review before checking this chore.', code: 'CHORE_CHECK_OWNER_CHANGED' }, { status: 409 })
      originalCommand = command.data
      scope.owner = originalCommand.owner
    }
    const parsed = verifyChoreSchema.safeParse(originalCommand ? {
      choreId: originalCommand.choreId, decision: originalCommand.decision, verificationNotes: originalCommand.verificationNotes,
    } : body)
    if (!parsed.success) {
      return choreJson({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { choreId, decision, verificationNotes } = parsed.data

    const result = await checkD1Chore({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }, { choreId, decision, verificationNotes, original: originalCommand })
    const effect = result.effect
    if (effect?.decision === 'approve' && !effect.profile) await recordBetaMetric(auth.user.family_id, 'chore_verified', { now: effect.at })
    try {
      if (effect?.assignee && !effect.notifiedInTx) {
        const recipient = effect.assignee
        await notificationServiceServer.sendNotification({ familyId: recipient.familyId, userId: recipient.id,
          title: decision === 'approve' ? 'Chore Verified!' : 'Have another go',
          message: decision === 'approve' ? `Your chore "${recipient.title}" has been verified. Great job!` : verificationNotes ? `"${recipient.title}": ${verificationNotes}` : `"${recipient.title}" needs another go.`,
          type: decision === 'approve' ? 'reward' : 'chore',
          actionUrl: choreNotificationDestination(choreId),
        })
        if (effect.xp?.levelUp && await isGamificationOn(auth.user.family_id)) await notificationServiceServer.sendNotification({ familyId: recipient.familyId, userId: recipient.id,
          title: `Level Up! ${effect.xp.newLevel}`, message: `You reached Level ${effect.xp.newLevel}! Keep it up!`, type: 'reward' })
      }
    } catch (notifyErr) { logRouteError('POST /api/chores/verify (notification)', notifyErr, getRequestId(request)) }
    return choreJson(result.body, { status: result.status })

    // Get the chore and verify family ownership
    // Status change, activity and XP award commit together. Previously the
    // status was committed first and an XP failure was only logged, so the
    // chore ended up verified with no XP and could never be re-verified to
    // retry. Now any failure rolls everything back and the request returns 500,
    // leaving the chore `completed` so verify can simply be retried.
    // Beta usage counts (#287): after the commit; never fails the request.
    // Default mode retains the best-effort post-commit sender. Opted-in notices
    // already committed atomically and skip this path; rolled-back rows never
    // become visible and a second legacy sender cannot duplicate them.
  } catch (error) {
    if (error instanceof HouseholdMemberIdentityConflict) return choreJson({ error: error.message, code: 'IDENTITY_CONFLICT' }, { status: 409 })
    logRouteError('POST /api/chores/verify', error, getRequestId(request))
    return choreJson({ error: 'Internal server error' }, { status: 500 })
  }
}
