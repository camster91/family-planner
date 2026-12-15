import { type NextRequest } from 'next/server'
import { mcpJson, mcpOrigin, mcpPreflight, mcpResourceUrl } from '@/lib/mcp/http'
import { MCP_SCOPE } from '@/lib/mcp/oauth-store'

export const dynamic = 'force-dynamic'

/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728) for /api/mcp. Served at the
 * root and at the resource-specific path (/.well-known/oauth-protected-resource/api/mcp).
 */
export function GET(request: NextRequest) {
  return mcpJson({
    resource: mcpResourceUrl(request),
    authorization_servers: [mcpOrigin(request)],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Herewoven',
  })
}

export function OPTIONS() {
  return mcpPreflight()
}
