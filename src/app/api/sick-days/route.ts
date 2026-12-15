import { NextRequest, NextResponse } from 'next/server'
import { getRequestActor } from '@/lib/supabase/server'
import { readD1SickDays, createD1SickDay } from '@/lib/cloudflare/health'
import { refusePairedDevice } from '@/lib/device-route'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { createSickDaySchema } from '@/lib/validations'

type SessionUser = { id: string; email: string; role?: string; family_id?: string | null }

export async function GET(request: NextRequest) {
  const deviceRefusal = await refusePairedDevice(request)
  if (deviceRefusal) return deviceRefusal

  const serverActor = await getRequestActor(request)
  if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user: SessionUser = serverActor
  const gate = await featureGate(user.family_id, 'sick-days')
  if (gate) return gate
  if (!user.family_id) return NextResponse.json({ sickDays: [] })

  const result = await readD1SickDays({
    userId: serverActor.id,
    familyId: user.family_id,
    role: serverActor.role ?? user.role ?? '',
    generation: serverActor.tokenVersion,
  })
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

  // D1 (#102): a teen or child sees only their own sick days, and only their
  // own medications inside them.
}

export async function POST(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const serverActor = await getRequestActor(request)
    if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const user: SessionUser = serverActor
    const gate = await featureGate(user.family_id, 'sick-days')
    if (gate) return gate
    if (!user.family_id) return NextResponse.json({ error: 'No family' }, { status: 400 })
    // Owner decision 2026-11-19: a child views their own sick days but does
    // not start one; a parent does. Checked before the body is read.
    if ((serverActor?.role ?? user.role) === 'child') {
      return NextResponse.json({ error: 'Ask a parent to start a sick day' }, { status: 403 })
    }

    let json: unknown
    try {
      json = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = createSickDaySchema.safeParse(json)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }
    const body = parsed.data

    const result = await createD1SickDay({
      userId: serverActor.id,
      familyId: user.family_id,
      role: serverActor.role ?? user.role ?? '',
      generation: serverActor.tokenVersion,
    }, body)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })

    // The sick person must be a member of the caller's family.
    // D1 (#102): a teen or child may report only themselves as sick.
  } catch (error) {
    logRouteError('POST /api/sick-days', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
