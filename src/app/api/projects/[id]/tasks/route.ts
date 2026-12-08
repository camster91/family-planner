import { parseProjectTaskPaging } from "@/lib/project-task-paging";
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { createProjectTaskSchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { createD1ProjectTask, readD1ProjectTasks } from '@/lib/cloudflare/notes-projects'

export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ id: string }>
}

// GET — Family/project-scoped tasks. Opt-in limit=1..100[&cursor=] uses
// position/created_at/id keysets and nextCursor bound to family/project/completed.
// Legacy requests without limit retain the unpaged { tasks } shape/order.
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    const { id: projectId } = await context.params

    if (!projectId) {
      return NextResponse.json(
        { error: 'Project ID is required' },
        { status: 400 }
      )
    }

    const { searchParams } = new URL(request.url)
    const filterCompleted = searchParams.get('completed')

    const scope = { familyId: auth.user.family_id, projectId, completed:
      filterCompleted === 'true' ? true : filterCompleted === 'false' ? false : null }
    const paging = parseProjectTaskPaging(searchParams, scope)
    if (!paging.ok) return NextResponse.json({ error: paging.error }, { status: 400 })
    const result = await readD1ProjectTasks({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, projectId, scope.completed, paging)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // The project is looked up with the caller's household: another
    // household's project is the same 404 as a missing one (#289). Keep this
    // PostgreSQL-only existence check after the native branch; Prisma is
    // intentionally unavailable when storageBackend() is D1.
  } catch (error) {
    logRouteError('GET /api/projects/[id]/tasks', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST — Create a new task within a project. Any household member (parent,
// teen, child); the "Add task" form on /dashboard/projects/[id] calls it
// (route inventory F-5, #289). Active projects only.
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    const { id: projectId } = await context.params

    if (!projectId) {
      return NextResponse.json(
        { error: 'Project ID is required' },
        { status: 400 }
      )
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = createProjectTaskSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError

    const result = await createD1ProjectTask({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, projectId, parsed.data, key)
    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotency-Replayed': 'true', 'Cache-Control': 'private, no-store' } : { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof D1PersonReceiptError) return idempotencyError(error.code)
    logRouteError('POST /api/projects/[id]/tasks', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
