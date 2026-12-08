import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body";
import { rewardActionCommandSchema, rewardActionCommandsEnabled, rewardActionOwnerMatches, rewardActionTimeRefusal, type RewardActionCommand } from "@/lib/reward-action-command";
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { claimRewardSchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { recordBetaMetric } from '@/lib/beta-metrics'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { InsufficientRewardXpError } from '@/lib/reward-mutations'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { claimD1Reward } from '@/lib/cloudflare/rewards'


// POST - Claim a reward (children/teens)
//
// Concurrency (#185): the previous version read the reward's availability and the
// user's XP OUTSIDE the transaction, then wrote `xp: (user.xp || 0) - cost` — an
// absolute value, not an increment, with no `status: 'available'` predicate on
// the write. Two concurrent claims of the same reward both passed the pre-check
// and both deducted; two claims of different rewards last-write-wins the XP
// column, so one deduction was silently lost.
//
// Now the whole decision happens inside one transaction, guarded by conditional
// writes that the database evaluates atomically:
//   * the reward is claimed with `updateMany({ where: { status: 'available' } })`
//     and the claim aborts if it matched zero rows;
//   * XP is deducted with `updateMany({ where: { xp: { gte: cost } } })`, so the
//     balance check and the deduction cannot be interleaved;
//   * XP uses `increment`, never an absolute write, so concurrent deductions
//     compose instead of overwriting each other.
export async function handleRewardClaimRequest(request: NextRequest, mode: "legacy" | "owned" = "legacy") {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'rewards')
    if (gate) return gate
    if (mode === "owned" && !rewardActionCommandsEnabled()) return NextResponse.json({ error: "Reward commands unavailable", code: "REWARD_COMMAND_UNAVAILABLE" }, { status: 503 })

    let body: unknown
    try {
      body = await readBoundedJson(request, 8192)
    } catch (error) {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 })
    }
    let originalCommand: RewardActionCommand | null = null
    if (mode === "owned") {
      const command = rewardActionCommandSchema.safeParse(body)
      if (!command.success || command.data.kind !== "claim") return NextResponse.json({ error: "Invalid reward command", code: "REWARD_COMMAND_INVALID" }, { status: 400 })
      if (!rewardActionOwnerMatches(command.data, { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, tokenVersion: auth.payload.tv ?? 0 }))
        return NextResponse.json({ error: "Reward review owner changed", code: "REWARD_COMMAND_OWNER_CHANGED" }, { status: 409 })
      const timeRefusal = rewardActionTimeRefusal(command.data)
      if (timeRefusal) return NextResponse.json(timeRefusal.body, { status: timeRefusal.status })
      originalCommand = command.data
      body = { rewardId: originalCommand.rewardId }
    }
    const parsed = claimRewardSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { rewardId } = parsed.data
    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    if (mode === "owned" && !key) return idempotencyError("IDEMPOTENCY_KEY_REQUIRED")

    const result = await claimD1Reward(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      { rewardId }, key, originalCommand?.kind === 'claim' ? originalCommand : undefined,
    )
    // Beta usage counts (#287): only the fresh claim counts, as on Postgres.
    if (result.status === 200 && !result.replayed) await recordBetaMetric(auth.user.family_id, 'reward_claimed')
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store', ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) } })
    // Let keyed retries reach the stored receipt after the first claim changes
    // the status; a fresh keyed attempt is still refused inside the helper.
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    if (error instanceof InsufficientRewardXpError) {
      return NextResponse.json({ error: 'Not enough points for this reward' }, { status: 400 })
    }
    logRouteError('POST /api/rewards/claim', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
