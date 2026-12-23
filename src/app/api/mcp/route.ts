import type { NextRequest } from 'next/server'
import { handleMcpRequest, mcpMethodNotAllowed } from '@/lib/mcp/endpoint'
import { mcpPreflight } from '@/lib/mcp/http'

export const dynamic = 'force-dynamic'

// POST - MCP endpoint with every feature: the address in Settings, AI apps.
export async function POST(request: NextRequest) {
  return handleMcpRequest(request, 'full')
}

// GET - No server-to-client stream; this server answers each POST directly.
export async function GET() {
  return mcpMethodNotAllowed()
}

// DELETE - No sessions to end (stateless server).
export async function DELETE() {
  return mcpMethodNotAllowed()
}

export function OPTIONS() {
  return mcpPreflight()
}
