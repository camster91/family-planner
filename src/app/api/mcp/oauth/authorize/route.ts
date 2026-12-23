import { NextResponse, type NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { findMcpClient, isValidCodeChallenge } from '@/lib/mcp/oauth-store'
import { clientRedirect, PENDING_COOKIE, PENDING_TTL_MS, sealPendingAuthorization } from '@/lib/mcp/pending-authorization'
import { mcpResourceUrl } from '@/lib/mcp/http'

export const dynamic = 'force-dynamic'

function plainError(message: string) {
  return new NextResponse(`Herewoven could not start the AI app sign-in: ${message}`, {
    status: 400,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

// GET - OAuth authorization endpoint: check the AI app's request, then show the Allow page.
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams
  const client = await findMcpClient(await getD1Database(), q.get('client_id'))
  if (!client) return plainError('unknown app (client_id). Remove the connector and add it again.')
  const redirectUri = q.get('redirect_uri') ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : null)
  // Never redirect to an address the app did not register.
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) return plainError('the redirect address was not registered by this app.')

  const state = q.get('state')
  const back = (error: string, description: string) =>
    NextResponse.redirect(clientRedirect({ redirectUri, state }, { error, error_description: description }), 302)
  if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.')
  if (q.get('code_challenge_method') !== 'S256' || !isValidCodeChallenge(q.get('code_challenge'))) {
    return back('invalid_request', 'PKCE with S256 is required.')
  }
  const resource = q.get('resource')?.replace(/\/$/, '') ?? null
  if (resource !== null && resource !== mcpResourceUrl(request, 'full') && resource !== mcpResourceUrl(request, 'directory')) return back('invalid_target', 'Unknown resource.')

  const sealed = sealPendingAuthorization({
    clientId: client.id,
    redirectUri,
    codeChallenge: q.get('code_challenge')!,
    state: state && state.length <= 2000 ? state : null,
    resource,
  })
  const response = NextResponse.redirect(new URL('/dashboard/connect-ai', request.url), 302)
  response.cookies.set(PENDING_COOKIE, sealed, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(PENDING_TTL_MS / 1000),
  })
  response.headers.set('Cache-Control', 'no-store')
  return response
}
