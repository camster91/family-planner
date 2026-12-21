import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { getD1Database } from '@/lib/cloudflare/database'
import { createD1PaidJobs, readD1PaidJobs } from '@/lib/cloudflare/paid-jobs'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { parseLocalZone } from '@/lib/local-day-key'
import { createPaidJobsSchema } from '@/lib/validations'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * GET /api/allowance/jobs?tz=<IANA> — kids' paid jobs, earnings and jars.
 * A parent gets every child/teen in the household; a child or teen gets only
 * themselves. `earned_this_week_cents` counts jobs approved since the start of
 * the earning week (the day after payday), in the caller's zone.
 */
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const gate = await featureGate(auth.user.family_id, 'allowance')
    if (gate) return gate
    const zone = parseLocalZone(request.nextUrl.searchParams)
    if (!zone) return NextResponse.json({ error: 'Invalid time zone' }, { status: 400, headers: NO_STORE })
    const result = await readD1PaidJobs(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      zone,
      await getD1Database(),
    )
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    logRouteError('GET /api/allowance/jobs', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * POST /api/allowance/jobs — a parent posts paid jobs to one kid.
 * Body: `{ kid_id, template: 'younger' | 'older' }` (a starter set) or
 * `{ kid_id, jobs: [{ title, price_cents }] }`. Prices come from the shared
 * price list. A job the kid already has open is skipped. Idempotency-Key
 * makes a retry replay the first answer.
 */
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const gate = await featureGate(auth.user.family_id, 'allowance')
    if (gate) return gate
    if (auth.user.role !== 'parent') return NextResponse.json({ error: 'Only parents can post paid jobs' }, { status: 403 })
    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    let json: unknown
    try { json = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
    const parsed = createPaidJobsSchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    const result = await createD1PaidJobs(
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
    logRouteError('POST /api/allowance/jobs', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
