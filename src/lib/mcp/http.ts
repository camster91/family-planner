import { NextResponse, type NextRequest } from 'next/server'
import { appOrigin } from '@/lib/calendar-sync/config'
import type { McpScope } from './oauth-store'

/**
 * The public origin for OAuth metadata and links. The configured app URL wins
 * so a forged Host header cannot change the issuer; the request origin is the
 * fallback for local development.
 */
export function mcpOrigin(request: NextRequest): string {
  return appOrigin() ?? new URL(request.url).origin
}

/** The address of each MCP endpoint: every feature, or the one listed in app directories. */
const RESOURCE_PATHS: Record<McpScope, string> = { full: '/api/mcp', directory: '/mcp' }

export function mcpResourceUrl(request: NextRequest, scope: McpScope): string {
  return `${mcpOrigin(request)}${RESOURCE_PATHS[scope]}`
}

export function protectedResourceMetadataUrl(request: NextRequest, scope: McpScope): string {
  return `${mcpOrigin(request)}/.well-known/oauth-protected-resource${scope === 'full' ? '' : RESOURCE_PATHS[scope]}`
}

/**
 * CORS for the token-authenticated MCP endpoints only. They never read
 * cookies, so letting any origin call them exposes nothing a Bearer token
 * holder could not already do. Browser-based MCP clients need this.
 */
export const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
}

export function mcpJson(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): NextResponse {
  return NextResponse.json(body, {
    status: init.status ?? 200,
    headers: { 'Cache-Control': 'no-store', ...MCP_CORS_HEADERS, ...(init.headers ?? {}) },
  })
}

export function mcpPreflight(): NextResponse {
  return new NextResponse(null, { status: 204, headers: MCP_CORS_HEADERS })
}

export function oauthError(error: string, description: string, status = 400): NextResponse {
  return mcpJson({ error, error_description: description }, { status })
}
