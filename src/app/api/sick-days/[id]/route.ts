import { NextRequest, NextResponse } from 'next/server'
import { getRequestActor } from '@/lib/supabase/server'
import { updateD1SickDay, deleteD1SickDay } from '@/lib/cloudflare/health'
import { refusePairedDevice } from '@/lib/device-route'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

type SessionUser = { id: string; email: string; role?: string; family_id?: string | null }

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const { id } = await params
    const serverActor = await getRequestActor(request)
    if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const user: SessionUser = serverActor
    const gate = await featureGate(user.family_id, 'sick-days')
    if (gate) return gate
    if (!user.family_id) return NextResponse.json({ error: 'No family' }, { status: 400 })
    const familyId = user.family_id

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const result = await updateD1SickDay({
      userId: serverActor.id,
      familyId,
      role: serverActor.role ?? user.role ?? '',
      generation: serverActor.tokenVersion,
    }, id, body)
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
    // D1 (#102): editing a sick day is parent-only. Another member's record is
    // not visible to a teen or child at all, so it is "not found" for them.
  } catch (error) {
    logRouteError('PATCH /api/sick-days/[id]', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const deviceRefusal = await refusePairedDevice(request)
  if (deviceRefusal) return deviceRefusal

  const { id } = await params
  const serverActor = await getRequestActor(request)
  if (!serverActor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user: SessionUser = serverActor
  const gate = await featureGate(user.family_id, 'sick-days')
  if (gate) return gate
  if (!user.family_id) return NextResponse.json({ error: 'No family' }, { status: 400 })

  const result = await deleteD1SickDay({
    userId: serverActor.id,
    familyId: user.family_id,
    role: serverActor.role ?? user.role ?? '',
    generation: serverActor.tokenVersion,
  }, id)
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
}
