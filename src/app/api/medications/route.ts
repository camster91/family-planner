import { NextRequest, NextResponse } from 'next/server'
import { getRequestActor } from '@/lib/supabase/server'
import { readD1Medications, createD1Medication } from '@/lib/cloudflare/health'
import { refusePairedDevice } from '@/lib/device-refusal'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
type SessionUser = { id: string; email: string; role?: string; family_id?: string | null }

export async function GET(request: NextRequest) {
  const deviceRefusal = await refusePairedDevice(request)
  if (deviceRefusal) return deviceRefusal

  const serverActor = await getRequestActor(request)
  if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user: SessionUser = serverActor
  const gate = await featureGate(user.family_id, 'sick-days')
  if (gate) return gate
  if (!user.family_id) return NextResponse.json({ medications: [] })

  const result = await readD1Medications({
    userId: serverActor.id,
    familyId: user.family_id,
    role: serverActor.role ?? user.role ?? '',
    generation: serverActor.tokenVersion,
  })
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

  // D1 (#102): a teen or child sees only medications prescribed to them.
}

export async function POST(request: Request) {
  try {
    const deviceRefusal = await refusePairedDevice(request as NextRequest)
    if (deviceRefusal) return deviceRefusal

    const serverActor = await getRequestActor(request)
    if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const user: SessionUser = serverActor
    const gate = await featureGate(user.family_id, 'sick-days')
    if (gate) return gate
    if (!user.family_id) return NextResponse.json({ error: 'No family' }, { status: 400 })
    if (user.role !== 'parent') return NextResponse.json({ error: 'Parents only' }, { status: 403 })

    let body: {
      sick_day_id?: string
      person_id?: string
      name?: string
      dosage?: string
      schedule?: string
      next_dose_at?: string
      notes?: string
    }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 })
    }
    if (!body.person_id || !body.name || !body.dosage || !body.schedule) {
      return NextResponse.json({ error: 'person_id, name, dosage, and schedule required' }, { status: 400 })
    }
    if (
      typeof body.person_id !== 'string' ||
      typeof body.name !== 'string' ||
      typeof body.dosage !== 'string' ||
      typeof body.schedule !== 'string' ||
      (body.notes != null && typeof body.notes !== 'string') ||
      (body.sick_day_id != null && typeof body.sick_day_id !== 'string')
    ) {
      return NextResponse.json({ error: 'person_id, name, dosage, schedule and notes must be strings' }, { status: 400 })
    }
    if (body.next_dose_at && (typeof body.next_dose_at !== 'string' || Number.isNaN(Date.parse(body.next_dose_at)))) {
      return NextResponse.json({ error: 'next_dose_at must be an ISO date-time' }, { status: 400 })
    }

    const result = await createD1Medication({
      userId: serverActor.id,
      familyId: user.family_id,
      role: serverActor.role ?? user.role ?? '',
      generation: serverActor.tokenVersion,
    }, body)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // The person and (optional) sick day must belong to the caller's family;
    // otherwise a parent could attach records to another household's rows.
  } catch (err) {
    logRouteError('POST /api/medications', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
