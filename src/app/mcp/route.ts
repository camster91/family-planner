import type { NextRequest } from 'next/server'
import { handleMcpRequest, mcpMethodNotAllowed } from '@/lib/mcp/endpoint'
import { mcpPreflight } from '@/lib/mcp/http'

export const dynamic = 'force-dynamic'

// POST - MCP endpoint listed in Claude's and ChatGPT's app directories: the everyday tools only.
export async function POST(request: NextRequest) {
  return handleMcpRequest(request, 'directory')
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
