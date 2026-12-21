import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { idempotencyError } from '@/lib/idempotency'
import { getD1Database } from '@/lib/cloudflare/database'
import { deleteD1PaidJob, updateD1PaidJob } from '@/lib/cloudflare/paid-jobs'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { updatePaidJobSchema } from '@/lib/validations'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * PATCH /api/allowance/jobs/[id] — a parent renames or reprices a paid job not yet approved.
 * A new price applies to every not-yet-approved copy of the same job in the
 * household (same job, same pay). 409 once approved.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const gate = await featureGate(auth.user.family_id, 'allowance')
    if (gate) return gate
    if (auth.user.role !== 'parent') return NextResponse.json({ error: 'Only parents can change paid jobs' }, { status: 403 })
    let json: unknown
    try { json = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
    const parsed = updatePaidJobSchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    const result = await updateD1PaidJob(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      id,
      parsed.data,
      await getD1Database(),
    )
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('PATCH /api/allowance/jobs/[id]', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** DELETE /api/allowance/jobs/[id] — a parent removes a paid job not yet approved. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const gate = await featureGate(auth.user.family_id, 'allowance')
    if (gate) return gate
    if (auth.user.role !== 'parent') return NextResponse.json({ error: 'Only parents can remove paid jobs' }, { status: 403 })
    const result = await deleteD1PaidJob(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      id,
      await getD1Database(),
    )
    return NextResponse.json(result.body, { status: result.status, headers: NO_STORE })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('DELETE /api/allowance/jobs/[id]', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
