import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body";
import { rewardActionCommandSchema, rewardActionCommandsEnabled, rewardActionOwnerMatches, rewardActionTimeRefusal, type RewardActionCommand } from "@/lib/reward-action-command";
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { approveD1Reward } from '@/lib/cloudflare/rewards'


// POST - Approve a claimed reward (parents only)
export async function handleRewardApprovalRequest(request: NextRequest, mode: "legacy" | "owned" = "legacy") {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'rewards')
    if (gate) return gate
    if (mode === "owned" && !rewardActionCommandsEnabled()) return NextResponse.json({ error: "Reward commands unavailable", code: "REWARD_COMMAND_UNAVAILABLE" }, { status: 503 })

    if (auth.user.role !== 'parent') {
      return NextResponse.json({ error: 'Only parents can approve rewards' }, { status: 403 })
    }

    let body: unknown
    try {
      body = await readBoundedJson(request, 8192)
    } catch (error) {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 })
    }
    let originalCommand: RewardActionCommand | null = null
    if (mode === "owned") {
      const command = rewardActionCommandSchema.safeParse(body)
      if (!command.success || command.data.kind !== "approve") return NextResponse.json({ error: "Invalid reward command", code: "REWARD_COMMAND_INVALID" }, { status: 400 })
      if (!rewardActionOwnerMatches(command.data, { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, tokenVersion: auth.payload.tv ?? 0 }))
        return NextResponse.json({ error: "Reward review owner changed", code: "REWARD_COMMAND_OWNER_CHANGED" }, { status: 409 })
      const timeRefusal = rewardActionTimeRefusal(command.data)
      if (timeRefusal) return NextResponse.json(timeRefusal.body, { status: timeRefusal.status })
      originalCommand = command.data
      body = { rewardId: originalCommand.rewardId }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 })
    }
    const { rewardId } = body as { rewardId?: unknown }
    if (!rewardId || typeof rewardId !== 'string') {
      return NextResponse.json({ error: 'rewardId is required' }, { status: 400 })
    }
    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    if (mode === "owned" && !key) return idempotencyError("IDEMPOTENCY_KEY_REQUIRED")

    const result = await approveD1Reward(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      { rewardId }, key, originalCommand?.kind === 'approve' ? originalCommand : undefined,
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store', ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) } })
    // Let keyed retries reach the stored receipt after the first approval has
    // transitioned the row to redeemed; the helper guards fresh approvals.
    // Notify the child only for the fresh conditional transition.
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('POST /api/rewards/approve', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
