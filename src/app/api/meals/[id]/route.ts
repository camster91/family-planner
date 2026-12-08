import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { featureGate } from '@/lib/feature-gate-server'
import { parseDateOnly } from '@/lib/dates'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { updateMealSchema } from '@/lib/validations'
import { deleteD1Meal, readD1MealState, updateD1Meal } from '@/lib/cloudflare/meals'
import { readIdempotencyKey } from '@/lib/idempotency'

export const dynamic = 'force-dynamic'

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const

// GET - Read one meal under the caller's exact current household/session
// context. The meals page uses this bounded read after an interrupted delete;
// it must never infer absence from a range/paginated collection.
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'meals')
    if (gate) return gate

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    const expectedUserId = searchParams.get('expected_user_id')
    const expectedFamilyId = searchParams.get('expected_family_id')
    const expectedGeneration = searchParams.get('expected_generation')
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      tokenVersion: auth.payload.tv ?? 0,
    }

    const expected = expectedUserId !== null || expectedFamilyId !== null || expectedGeneration !== null
      ? { userId: expectedUserId ?? '', familyId: expectedFamilyId ?? '', generation: expectedGeneration === null ? NaN : Number(expectedGeneration) }
      : undefined
    const result = await readD1MealState({ userId: actor.userId, familyId: actor.familyId, generation: actor.tokenVersion, role: auth.user.role }, id, expected)
    if (result.response) return NextResponse.json(result.response.body, { status: result.response.status, headers: { 'Cache-Control': 'private, no-store' } })
    return NextResponse.json({ state: result.state, meal: { id: result.mealId }, context: { userId: actor.userId, familyId: actor.familyId, generation: actor.tokenVersion } }, { headers: { 'Cache-Control': 'private, no-store' } })

    // The exact read renews the authenticated actor under the same ordered
    // user/household locks used by meal mutations. The initial HTTP auth is a
    // gate, not the final authority for an Undo receipt.
  } catch (err) {
    logRouteError('GET /api/meals/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH - Update a meal slot. Optional `recipe_id` (same household; null
// unlinks) and `servings` (null clears). Linking without `recipe_name` sets the
// snapshot to the recipe title; unlinking keeps the existing snapshot.
export async function PATCH(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'meals')
    if (gate) return gate

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const fields = updateMealSchema.safeParse(body)
    if (!fields.success) {
      return NextResponse.json({ error: fields.error.issues[0].message }, { status: 400 })
    }
    const { id, recipe_name, notes, cook_id } = fields.data
    const { date, meal_type, recipe_id, servings } = body

    let mealDate: Date | undefined
    if (date !== undefined) {
      const parsed = parseDateOnly(date)
      if (!parsed) {
        return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
      }
      mealDate = parsed
    }

    if (meal_type !== undefined && !MEAL_TYPES.includes(meal_type)) {
      return NextResponse.json({ error: `meal_type must be one of: ${MEAL_TYPES.join(', ')}` }, { status: 400 })
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    const result = await updateD1Meal(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      { id, recipe_name, notes, cook_id, date, meal_type, recipe_id, servings },
      key,
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store', ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) } })
    // The cook must be a member of the caller's family (#102).
  } catch (err) {
    logRouteError('PATCH /api/meals/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE - Remove a meal slot
export async function DELETE(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'meals')
    if (gate) return gate

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 })
    }

    const expectedUserId = searchParams.get('expected_user_id')
    const expectedFamilyId = searchParams.get('expected_family_id')
    const expectedGeneration = searchParams.get('expected_generation')
    const hasExpectedOwner =
      expectedUserId !== null ||
      expectedFamilyId !== null ||
      expectedGeneration !== null
    let expectedOwner:
      | { userId: string; familyId: string; generation: number }
      | undefined
    if (hasExpectedOwner) {
      const generation = expectedGeneration === null ? NaN : Number(expectedGeneration)
      if (
        !expectedUserId ||
        !expectedFamilyId ||
        !Number.isSafeInteger(generation) ||
        generation < 0
      )
        return NextResponse.json(
          { error: { code: 'MEAL_OWNER_CHANGED' } },
          { status: 409, headers: { 'Cache-Control': 'private, no-store' } },
        )
      expectedOwner = {
        userId: expectedUserId,
        familyId: expectedFamilyId,
        generation,
      }
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    const result = await deleteD1Meal(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      id,
      key,
      expectedOwner ? { userId: expectedOwner.userId, familyId: expectedOwner.familyId, generation: expectedOwner.generation } : undefined,
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store', ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}) } })

    // Recovery deletes carry the exact owner snapshot captured by the prior
    // read. The existing meal authority transaction rechecks it under the
    // ordered locks, with no nested transaction for batched meals. Legacy
    // callers omit these parameters and retain the existing path below.
  } catch (err) {
    logRouteError('DELETE /api/meals/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
