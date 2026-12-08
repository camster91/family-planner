import { NextRequest, NextResponse } from 'next/server'
import { updateD1BudgetCategory, deleteD1BudgetCategory } from '@/lib/cloudflare/budget'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { updateCategorySchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ id: string }>
}

// PATCH — Update an existing budget category (family-scoped)
export async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'budget')
    if (gate) return gate

    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    const { id } = await context.params

    if (!id) {
      return NextResponse.json(
        { error: 'Category ID is required' },
        { status: 400 }
      )
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = updateCategorySchema.safeParse({ ...body, categoryId: id })
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }

    const result = await updateD1BudgetCategory(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 },
      id,
      parsed.data,
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // Verify the category exists and belongs to the user's family
    // If renaming, check for duplicate within the same family
  } catch (error) {
    logRouteError('PATCH /api/budget/categories/[id]', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE — Delete a budget category (family-scoped)
export async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'budget')
    if (gate) return gate

    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    const { id } = await context.params

    if (!id) {
      return NextResponse.json(
        { error: 'Category ID is required' },
        { status: 400 }
      )
    }

    const result = await deleteD1BudgetCategory(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 },
      id,
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // Verify the category exists and belongs to the user's family
    // Check if there are transactions using this category
  } catch (error) {
    logRouteError('DELETE /api/budget/categories/[id]', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
