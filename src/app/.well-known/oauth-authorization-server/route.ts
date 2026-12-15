import { type NextRequest } from 'next/server'
import { mcpJson, mcpOrigin, mcpPreflight } from '@/lib/mcp/http'
import { MCP_SCOPE } from '@/lib/mcp/oauth-store'

export const dynamic = 'force-dynamic'

/** OAuth 2.0 Authorization Server Metadata (RFC 8414) for AI app sign-in. */
export function GET(request: NextRequest) {
  const origin = mcpOrigin(request)
  return mcpJson({
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp/oauth/authorize`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [MCP_SCOPE],
    service_documentation: `${origin}/dashboard/settings#ai-apps`,
  })
}

export function OPTIONS() {
  return mcpPreflight()
}
