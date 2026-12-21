import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { getD1Database } from '@/lib/cloudflare/database'
import { recordD1Payday, updateD1PaydayWeekday } from '@/lib/cloudflare/paid-jobs'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { paydaySchema, paydaySettingsSchema } from '@/lib/validations'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * POST /api/allowance/payday — record payday for one kid.
 * Body: `{ kid_id, total_cents, spend_cents, save_cents, share_cents }`. The three
 * jar parts must add up to the total (400 SPLIT_MISMATCH), and the total must
 * equal the kid's approved, unpaid earnings right now (409 TOTAL_CHANGED with
 * the current `unpaid_cents`; 409 NOTHING_TO_PAY when zero). Records one
 * Payday, marks those jobs paid and so resets the unpaid total to zero, all
 * in one atomic batch. Idempotency-Key makes a retry replay the first answer.
 */
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const gate = await featureGate(auth.user.family_id, 'allowance')
    if (gate) return gate
    if (auth.user.role !== 'parent') return NextResponse.json({ error: 'Only parents can do payday' }, { status: 403 })
    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    let json: unknown
    try { json = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
    const parsed = paydaySchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    const result = await recordD1Payday(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      parsed.data,
      key,
      await getD1Database(),
    )
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { ...NO_STORE, ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) },
    })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('POST /api/allowance/payday', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * PATCH /api/allowance/payday — a parent sets the household payday.
 * Body: `{ payday_weekday }`, 0 = Sunday through 6 = Saturday.
 */
export async function PATCH(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const gate = await featureGate(auth.user.family_id, 'allowance')
    if (gate) return gate
    if (auth.user.role !== 'parent') return NextResponse.json({ error: 'Only parents can change payday' }, { status: 403 })
    let json: unknown
    try { json = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
    const parsed = paydaySettingsSchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    const result = await updateD1PaydayWeekday(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      parsed.data.payday_weekday,
      await getD1Database(),
    )
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('PATCH /api/allowance/payday', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
