import { type NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { resolveMcpAccessToken } from '@/lib/mcp/oauth-store'
import { handleMcpMessage } from '@/lib/mcp/server'
import { mcpJson, mcpOrigin, mcpPreflight, protectedResourceMetadataUrl, MCP_CORS_HEADERS } from '@/lib/mcp/http'
import { readBoundedText, RequestBodyTooLargeError } from '@/lib/bounded-body'

export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 1_000_000

function unauthorized(request: NextRequest, description: string) {
  return mcpJson(
    { error: 'invalid_token', error_description: description },
    {
      status: 401,
      headers: {
        'WWW-Authenticate': `Bearer realm="herewoven", resource_metadata="${protectedResourceMetadataUrl(request)}", error="invalid_token", error_description="${description}"`,
      },
    },
  )
}

// POST - MCP Streamable HTTP endpoint (JSON-RPC). Bearer token from Herewoven sign-in.
export async function POST(request: NextRequest) {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  if (!match) return unauthorized(request, 'Sign in with Herewoven to connect.')
  const actor = await resolveMcpAccessToken(await getD1Database(), match[1])
  if (!actor) return unauthorized(request, 'The access token is invalid or expired.')

  let body: unknown
  try {
    body = JSON.parse(await readBoundedText(request, MAX_BODY_BYTES))
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, { status: 413 })
    }
    return mcpJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })
  }
  const reply = await handleMcpMessage(body, { actor, origin: mcpOrigin(request) })
  if (reply === null) return new Response(null, { status: 202, headers: MCP_CORS_HEADERS })
  return mcpJson(reply)
}

// GET - No server-to-client stream; this server answers each POST directly.
export async function GET() {
  return mcpJson({ error: 'Use POST for MCP requests.' }, { status: 405, headers: { Allow: 'POST, OPTIONS' } })
}

// DELETE - No sessions to end (stateless server).
export async function DELETE() {
  return mcpJson({ error: 'This server has no sessions.' }, { status: 405, headers: { Allow: 'POST, OPTIONS' } })
}

export function OPTIONS() {
  return mcpPreflight()
}
