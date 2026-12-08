import { parseProjectPaging } from "@/lib/project-paging"
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { createProjectSchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { createD1Project, readD1Projects } from '@/lib/cloudflare/notes-projects'

export const dynamic = 'force-dynamic'

// GET — List projects for the user's family with task counts
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    const { searchParams } = new URL(request.url)
    const requestedStatus = searchParams.get('status')
    const status = requestedStatus && ['active', 'completed', 'archived'].includes(requestedStatus)
      ? requestedStatus : null
    const scope = { familyId: auth.user.family_id, status }
    const paging = parseProjectPaging(searchParams, scope)
    if (!paging.ok || (paging.paged && requestedStatus !== null && status === null)) {
      return NextResponse.json({ error: paging.ok ? 'Invalid project status filter' : paging.error }, { status: 400 })
    }
    const result = await readD1Projects({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, scope, paging)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    logRouteError('GET /api/projects', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST — Create a new project
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = createProjectSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError

    const result = await createD1Project({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, parsed.data, key)
    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotency-Replayed': 'true', 'Cache-Control': 'private, no-store' } : { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('POST /api/projects', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
