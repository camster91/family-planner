import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getRequestActor } from '@/lib/supabase/server'
import { updateD1Medication, deleteD1Medication } from '@/lib/cloudflare/health'
import { refusePairedDevice } from '@/lib/device-refusal'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
type SessionUser = { id: string; email: string; role?: string; family_id?: string | null }

const updateMedicationSchema = z
  .object(
    {
      markDoseTaken: z.boolean({ error: 'markDoseTaken must be a boolean' }).optional(),
      name: z.string({ error: 'name must be a string' }).trim().min(1, 'name is required').max(200).optional(),
      dosage: z.string({ error: 'dosage must be a string' }).trim().min(1, 'dosage is required').max(200).optional(),
      schedule: z.string({ error: 'schedule must be a string' }).trim().max(200).optional(),
      next_dose_at: z
        .string({ error: 'next_dose_at must be an ISO date-time or null' })
        .datetime({ offset: true, message: 'next_dose_at must be an ISO date-time or null' })
        .nullable()
        .optional(),
      // Hours from this dose to the next one, as the parent entered it.
      interval_hours: z
        .number({ error: 'interval_hours must be a number' })
        .finite()
        .min(1, 'interval_hours must be between 1 and 48')
        .max(48, 'interval_hours must be between 1 and 48')
        .optional(),
      notes: z.string({ error: 'notes must be a string' }).max(2000).nullable().optional(),
    },
    { error: 'Request body must be a JSON object' }
  )
  .refine((b) => !(b.interval_hours !== undefined && b.next_dose_at !== undefined), {
    message: 'Send next_dose_at or interval_hours, not both',
  })
  .refine((b) => b.interval_hours === undefined || b.markDoseTaken === true, {
    message: 'interval_hours is only allowed when logging a dose',
  })

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const deviceRefusal = await refusePairedDevice(request as NextRequest)
    if (deviceRefusal) return deviceRefusal

    const { id } = await params
    const serverActor = await getRequestActor(request)
    if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const user: SessionUser = serverActor
    const gate = await featureGate(user.family_id, 'sick-days')
    if (gate) return gate
    if (!user.family_id) return NextResponse.json({ error: 'No family' }, { status: 400 })

    let json: unknown
    try {
      json = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = updateMedicationSchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    const result = await updateD1Medication({
      userId: serverActor.id,
      familyId: user.family_id,
      role: serverActor.role ?? user.role ?? '',
      generation: serverActor.tokenVersion,
    }, id, parsed.data)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
    // D1 (#102): a teen or child can only see their own medications, so another
    // member's medication is "not found" for them, the same as a foreign one.
    // A teen or child may only log a dose of their own medication. Prescription
    // fields they send are ignored below; a request with no dose log is refused.
  } catch (err) {
    logRouteError('PATCH /api/medications/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const deviceRefusal = await refusePairedDevice(request as NextRequest)
    if (deviceRefusal) return deviceRefusal

    const { id } = await params
    const serverActor = await getRequestActor(request)
    if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const user: SessionUser = serverActor
    const gate = await featureGate(user.family_id, 'sick-days')
    if (gate) return gate
    if (!user.family_id) return NextResponse.json({ error: 'No family' }, { status: 400 })

    const result = await deleteD1Medication({
      userId: serverActor.id,
      familyId: user.family_id,
      role: serverActor.role ?? user.role ?? '',
      generation: serverActor.tokenVersion,
    }, id)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    logRouteError('DELETE /api/medications/[id]', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
