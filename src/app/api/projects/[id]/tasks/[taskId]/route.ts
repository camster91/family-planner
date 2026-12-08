import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { updateProjectTaskSchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { updateD1ProjectTask, deleteD1ProjectTask } from '@/lib/cloudflare/notes-projects'

export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ id: string; taskId: string }>
}

// PATCH — Update a task (family-scoped via project)
export async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    const { id: projectId, taskId } = await context.params

    if (!projectId || !taskId) {
      return NextResponse.json(
        { error: 'Project ID and Task ID are required' },
        { status: 400 }
      )
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = updateProjectTaskSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }

    const result = await updateD1ProjectTask({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, projectId, taskId, parsed.data)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // Verify the task exists and fetch its project's family for scoping
    // Ensure the task belongs to the specified project
    // Verify family ownership via the project
    // If assigned_to is being changed, verify the user belongs to the same family
    // Build update data — only include fields that were provided
    // Touch the project's updated_at
  } catch (error) {
    logRouteError('PATCH /api/projects/[id]/tasks/[taskId]', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// DELETE — Delete a task (family-scoped via project)
export async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'projects')
    if (gate) return gate

    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    const { id: projectId, taskId } = await context.params

    if (!projectId || !taskId) {
      return NextResponse.json(
        { error: 'Project ID and Task ID are required' },
        { status: 400 }
      )
    }

    const result = await deleteD1ProjectTask({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, projectId, taskId)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // Verify the task exists and the project belongs to the family
    // Ensure the task belongs to the specified project
    // Verify family ownership via the project
    // Touch the project's updated_at
  } catch (error) {
    logRouteError('DELETE /api/projects/[id]/tasks/[taskId]', error, getRequestId(request))
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
