import { NextResponse, type NextRequest } from 'next/server'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { getD1Database } from '@/lib/cloudflare/database'
import { findMcpClient, issueMcpAuthorizationCode } from '@/lib/mcp/oauth-store'
import { clientRedirect, openPendingAuthorization, PENDING_COOKIE } from '@/lib/mcp/pending-authorization'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

function done(body: Record<string, unknown>, status = 200) {
  const response = NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
  response.cookies.set(PENDING_COOKIE, '', { path: '/', maxAge: 0 })
  return response
}

// POST - A signed-in parent allows or cancels an AI app's connection request.
export async function POST(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const notParent = requireParent(auth.user.role)
    if (notParent) return notParent

    const pending = openPendingAuthorization(request.cookies.get(PENDING_COOKIE)?.value)
    if (!pending) return done({ error: 'This request has expired. Start again from your AI app.' }, 400)
    const db = await getD1Database()
    const client = await findMcpClient(db, pending.clientId)
    if (!client || !client.redirectUris.includes(pending.redirectUri)) {
      return done({ error: 'This AI app is no longer registered. Start again from your AI app.' }, 400)
    }

    let decision: unknown
    try {
      decision = ((await request.json()) as { decision?: unknown })?.decision
    } catch {
      decision = undefined
    }
    if (decision !== 'allow') {
      return done({ redirect: clientRedirect(pending, { error: 'access_denied', error_description: 'The user cancelled.' }) })
    }

    const issued = await issueMcpAuthorizationCode(db, {
      clientId: client.id,
      userId: auth.user.id,
      tokenVersion: auth.payload.tv ?? 0,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      resource: pending.resource,
    })
    if (!issued.ok) {
      const message = issued.error === 'not_parent' ? 'Only parents can connect AI apps.' : 'Please sign in again.'
      return done({ error: message }, issued.error === 'not_parent' ? 403 : 401)
    }
    return done({ redirect: clientRedirect(pending, { code: issued.code }) })
  } catch (err) {
    logRouteError('POST /api/mcp/oauth/consent', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
