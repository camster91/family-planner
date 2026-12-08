import { NextRequest, NextResponse } from 'next/server'
import { updateD1EmergencyContact, deleteD1EmergencyContact } from '@/lib/cloudflare/health'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { updateEmergencyContactSchema } from '@/lib/validations'

export const dynamic = 'force-dynamic'

// PATCH - Update an emergency contact
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'emergency')
    if (gate) return gate

    // D1 (#102): teens and children may read emergency contacts but not change them.
    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    const { id } = await params
    let json: unknown
    try {
      json = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    // The create rules, every field optional: person_name and relationship
    // cannot be cleared; other text fields clear with "" or null.
    const parsed = updateEmergencyContactSchema.safeParse(json)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }
    const result = await updateD1EmergencyContact({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, id, parsed.data)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
    // Only the keys the caller sent (zod drops unknown keys).
    // A linked person must be a member of the caller's family (#102).
  } catch (err) {
    logRouteError('PATCH /api/emergency-contacts/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE - Remove an emergency contact
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'emergency')
    if (gate) return gate

    // D1 (#102): teens and children may read emergency contacts but not change them.
    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError

    const { id } = await params

    const result = await deleteD1EmergencyContact({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, id)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    logRouteError('DELETE /api/emergency-contacts/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
