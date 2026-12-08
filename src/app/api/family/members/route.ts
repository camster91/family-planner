import { authenticateRequest } from '@/lib/api-auth'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET /api/family/members
 * Returns basic info about the user's family members.
 * Used by feature pages that need an assignee selector (pickups, allowance).
 */
export async function GET(request: NextRequest) {
  const [payload, error] = await authenticateRequest(request)
  if (error) return error
  const { getD1Database } = await import('@/lib/cloudflare/database')
  const { readD1FamilyMembers } = await import('@/lib/cloudflare/membership')
  return NextResponse.json({ members: await readD1FamilyMembers(await getD1Database(), payload.userId, payload.tv ?? 0) })
  // Email addresses are useful on the parent-only Family page, but this
  // endpoint is also used by kid-accessible selectors (sick days and meals).
  // Keep the shared member response name-only for teens/children.
}
