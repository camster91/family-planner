import { type NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { readBoundedText } from '@/lib/bounded-body'
import { exchangeMcpAuthorizationCode, refreshMcpTokens } from '@/lib/mcp/oauth-store'
import { mcpJson, mcpPreflight, oauthError } from '@/lib/mcp/http'

export const dynamic = 'force-dynamic'

async function readParams(request: NextRequest): Promise<URLSearchParams | null> {
  try {
    const text = await readBoundedText(request, 16_384)
    const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type === 'application/json') {
      const json = JSON.parse(text) as Record<string, unknown>
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(json)) if (typeof v === 'string') params.set(k, v)
      return params
    }
    return new URLSearchParams(text)
  } catch {
    return null
  }
}

// POST - OAuth token endpoint: authorization_code (with PKCE) and refresh_token grants.
export async function POST(request: NextRequest) {
  const params = await readParams(request)
  if (!params) return oauthError('invalid_request', 'Send form-encoded token parameters.')
  const db = await getD1Database()
  const grant = params.get('grant_type')
  const result =
    grant === 'authorization_code'
      ? await exchangeMcpAuthorizationCode(db, {
          code: params.get('code'),
          clientId: params.get('client_id') ?? undefined,
          redirectUri: params.get('redirect_uri') ?? undefined,
          codeVerifier: params.get('code_verifier'),
        })
      : grant === 'refresh_token'
        ? await refreshMcpTokens(db, { refreshToken: params.get('refresh_token'), clientId: params.get('client_id') ?? undefined })
        : null
  if (!result) return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.')
  if (!result.ok) return oauthError(result.error, result.description, result.error === 'invalid_client' ? 401 : 400)
  return mcpJson(result.tokens, { headers: { Pragma: 'no-cache' } })
}

export function OPTIONS() {
  return mcpPreflight()
}
