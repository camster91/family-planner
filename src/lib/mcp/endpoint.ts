import { type NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { mcpJson, mcpOrigin, protectedResourceMetadataUrl, MCP_CORS_HEADERS } from './http'
import { resolveMcpAccessToken, type McpScope } from './oauth-store'
import { handleMcpMessage } from './server'
import { readBoundedText, RequestBodyTooLargeError } from '@/lib/bounded-body'

const MAX_BODY_BYTES = 1_000_000

function unauthorized(request: NextRequest, scope: McpScope, description: string) {
  return mcpJson(
    { error: 'invalid_token', error_description: description },
    {
      status: 401,
      headers: {
        'WWW-Authenticate': `Bearer realm="herewoven", resource_metadata="${protectedResourceMetadataUrl(request, scope)}", error="invalid_token", error_description="${description}"`,
      },
    },
  )
}

/** One MCP Streamable HTTP request (JSON-RPC) at either address, with a Bearer token from Herewoven sign-in. */
export async function handleMcpRequest(request: NextRequest, scope: McpScope): Promise<Response> {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  if (!match) return unauthorized(request, scope, 'Sign in with Herewoven to connect.')
  const actor = await resolveMcpAccessToken(await getD1Database(), match[1])
  // A connection made for the directory address cannot be used to reach everything.
  if (!actor || (scope === 'full' && actor.scope !== 'full')) return unauthorized(request, scope, 'The access token is invalid or expired.')

  let body: unknown
  try {
    body = JSON.parse(await readBoundedText(request, MAX_BODY_BYTES))
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, { status: 413 })
    }
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })
  }
  const reply = await handleMcpMessage(body, { actor, origin: mcpOrigin(request), scope })
  if (reply === null) return new Response(null, { status: 202, headers: MCP_CORS_HEADERS })
  return mcpJson(reply)
}

/** No server-to-client stream and no sessions: only POST does anything. */
export function mcpMethodNotAllowed() {
  return mcpJson({ error: 'Use POST for MCP requests.' }, { status: 405, headers: { Allow: 'POST, OPTIONS' } })
}
