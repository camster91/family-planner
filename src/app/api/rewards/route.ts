import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body"
import { parseRewardPaging } from '@/lib/reward-paging'
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { createRewardSchema, updateRewardSchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { createD1Reward, readD1Rewards, updateD1Reward } from '@/lib/cloudflare/rewards'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'

export const dynamic = 'force-dynamic'

// GET - List rewards for the user's family
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'rewards')
    if (gate) return gate

    const { searchParams } = new URL(request.url)
    const status = searchParams.get('status')
    const actor = { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }
    if (searchParams.has('rewardId')) {
      const id = searchParams.get('rewardId')!
      if (searchParams.getAll('rewardId').length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || ['limit', 'cursor', 'status'].some(key => searchParams.has(key)))
        return NextResponse.json({ error: 'Invalid reward target', code: 'REWARDS_INVALID_PAGE' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
      const result = await readD1Rewards(actor, { rewardId: id, status: null, paging: { ok: true, paged: false } })
      return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const paging = parseRewardPaging(searchParams, auth.user.family_id)
    if (!paging.ok) return NextResponse.json({ error: paging.error, code: 'REWARDS_INVALID_PAGE' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
    const result = await readD1Rewards(actor, { status, paging })
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
    // Exact target inspection is separate from collection absence. Legacy
    // servers may ignore this opt-in filter; the client still matches the ID.
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('GET /api/rewards', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST - Create a new reward (parents only)
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'rewards')
    if (gate) return gate

    if (auth.user.role !== 'parent') {
      return NextResponse.json({ error: 'Only parents can create rewards' }, { status: 403 })
    }

    let body: unknown
    try {
      body = await readBoundedJson(request, 16 * 1024)
    } catch (error) {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 })
    }
    const parsed = createRewardSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    const result = await createD1Reward({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }, parsed.data, key)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store', ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) } })
    // Notify family members about new reward
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('POST /api/rewards', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH - Update a reward (parents only)
export async function PATCH(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'rewards')
    if (gate) return gate

    if (auth.user.role !== 'parent') {
      return NextResponse.json({ error: 'Only parents can update rewards' }, { status: 403 })
    }

    let body: unknown
    try {
      body = await readBoundedJson(request, 16 * 1024)
    } catch (error) {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 })
    }
    const parsed = updateRewardSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    const result = await updateD1Reward({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 }, parsed.data, key)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store', ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) } })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('PATCH /api/rewards', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
