import { NextResponse, type NextRequest } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { getD1Database, type D1Store } from '@/lib/cloudflare/database'
import type { TokenPayload } from '@/lib/auth'

export const PLATFORM_NO_STORE = { 'Cache-Control': 'private, no-store' }

/** Whether this account runs this Herewoven. Being a parent is not enough. */
export async function isPlatformOwner(userId: string, db?: D1Store): Promise<boolean> {
  try {
    const row = await (db ?? (await getD1Database()))
      .withSession('first-primary')
      .prepare('SELECT user_id FROM "PlatformOwner" WHERE user_id = ?1')
      .bind(userId)
      .first<{ user_id: string }>()
    return row !== null
  } catch {
    // Migration 0031 is not applied yet: nobody is the owner.
    return false
  }
}

/** For /api/platform/*. Everyone else gets the same 404 as a page that does not exist. */
export async function authenticatePlatformOwner(request: NextRequest): Promise<[TokenPayload, null] | [null, NextResponse]> {
  const [payload, error] = await authenticateRequest(request)
  if (error) return [null, error]
  if (!(await isPlatformOwner(payload.userId))) {
    return [null, NextResponse.json({ error: 'Not found' }, { status: 404, headers: PLATFORM_NO_STORE })]
  }
  return [payload, null]
}
