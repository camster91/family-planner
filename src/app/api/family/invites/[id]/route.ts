import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
export const dynamic = 'force-dynamic'

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const [auth, error] = await authenticateWithFamily(request)
  if (error) return error
  const parentError = requireParent(auth.user.role)
  if (parentError) return parentError

  const { id } = await params
  const familyId = auth.user.family_id
  const { getD1Database } = await import('@/lib/cloudflare/database')
  const { revokeD1Invite } = await import('@/lib/cloudflare/invites')
  const { revokedInviteSummaries } = await import('@/lib/cloudflare/invites-http')
  const removed = await revokeD1Invite(await getD1Database(), {
    userId: auth.user.id, familyId, generation: auth.payload.tv ?? 0,
  }, id, randomUUID(), revokedInviteSummaries(), Date.now())
  return removed ? NextResponse.json({ success: true }) : NextResponse.json({ error: 'Invite not found' }, { status: 404 })

  // The revoke and its household audit row (#285) commit together.
}
