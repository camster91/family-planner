import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { getClientIp } from '@/lib/client-ip'
import { createEmailInviteSchema } from '@/lib/validations'
import {
  normalizeEmail,
} from '@/lib/family-invite'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { refuseSampleAccount } from '@/lib/sample-account'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const [auth, error] = await authenticateWithFamily(request)
  if (error) return error
  const parentError = requireParent(auth.user.role)
  if (parentError) return parentError

  const { getD1Database } = await import('@/lib/cloudflare/database')
  const { readD1Invites } = await import('@/lib/cloudflare/invites')
  return NextResponse.json({ invites: await readD1Invites(await getD1Database(), {
    userId: auth.user.id, familyId: auth.user.family_id, generation: auth.payload.tv ?? 0,
  }, Date.now()) })
}

export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const parentError = requireParent(auth.user.role)
    if (parentError) return parentError
    const sample = refuseSampleAccount(auth.user.id)
    if (sample) return sample

    const ip = getClientIp(request)
    const familyLimit = await checkRateLimit(`invite:${auth.user.family_id}`, 20, 60 * 60 * 1000)
    const ipLimit = await checkRateLimit(`invite-ip:${ip}`, 30, 60 * 60 * 1000)
    if (!familyLimit.allowed || !ipLimit.allowed) {
      return NextResponse.json({ error: 'Too many invites. Try again later.' }, { status: 429 })
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    const parsed = createEmailInviteSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const email = normalizeEmail(parsed.data.email)
    if (!email) {
      return NextResponse.json({ error: 'Valid email is required' }, { status: 400 })
    }

    const { createD1InviteHttp } = await import('@/lib/cloudflare/invites-http')
    return await createD1InviteHttp({ userId: auth.user.id, familyId: auth.user.family_id, generation: auth.payload.tv ?? 0 }, email, parsed.data.role)
  } catch (error) {
    logRouteError('POST /api/family/invites', error, getRequestId(request))
    const message = error instanceof Error ? error.message : ''
    if (message.includes('MAILGUN_API_KEY')) {
      return NextResponse.json(
        // Shown to the parent: no server variable names. The operator sees
        // the cause in the route error log.
        { error: 'Email invites are not available right now. Share the family code or link below instead.' },
        { status: 503 }
      )
    }
    return NextResponse.json({ error: 'Failed to send invite' }, { status: 500 })
  }
}
