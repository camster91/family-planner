import { type NextRequest } from 'next/server'
import { mcpJson, mcpOrigin, mcpPreflight, mcpResourceUrl } from '@/lib/mcp/http'
import { MCP_SCOPE } from '@/lib/mcp/oauth-store'

export const dynamic = 'force-dynamic'

/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728). The root and
 * /.well-known/oauth-protected-resource/api/mcp describe /api/mcp;
 * /.well-known/oauth-protected-resource/mcp describes /mcp.
 */
export async function GET(request: NextRequest) {
  const scope = request.nextUrl.pathname.replace(/\/+$/, '').endsWith('/oauth-protected-resource/mcp') ? 'directory' : 'full'
  return mcpJson({
    resource: mcpResourceUrl(request, scope),
    authorization_servers: [mcpOrigin(request)],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Herewoven',
  })
}

export function OPTIONS() {
  return mcpPreflight()
}
