import { type NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { readBoundedJson } from '@/lib/bounded-body'
import { registerMcpClient } from '@/lib/mcp/oauth-store'
import { mcpJson, mcpPreflight, oauthError } from '@/lib/mcp/http'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { getClientIp } from '@/lib/client-ip'

export const dynamic = 'force-dynamic'

// POST - OAuth Dynamic Client Registration (RFC 7591) for AI apps. Public clients only.
export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(`mcp-register:${getClientIp(request)}`, 20, 60 * 60 * 1000)
  if (!limit.allowed) return oauthError('too_many_requests', 'Too many registrations. Try again later.', 429)
  let body: Record<string, unknown>
  try {
    const parsed = await readBoundedJson(request, 16_384)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    body = parsed as Record<string, unknown>
  } catch {
    return oauthError('invalid_client_metadata', 'Send JSON client metadata.')
  }
  const authMethod = body.token_endpoint_auth_method
  if (authMethod !== undefined && authMethod !== 'none') {
    return oauthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported.')
  }
  const result = await registerMcpClient(await getD1Database(), { clientName: body.client_name, redirectUris: body.redirect_uris })
  if (!result.ok) return oauthError(result.error, result.description)
  return mcpJson(
    {
      client_id: result.client.id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: result.client.name,
      redirect_uris: result.client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    { status: 201 },
  )
}

export function OPTIONS() {
  return mcpPreflight()
}
