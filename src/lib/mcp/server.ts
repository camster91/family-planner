/**
 * A stateless MCP server over Streamable HTTP: every request is one JSON-RPC
 * message (or batch) POSTed to /api/mcp or /mcp and answered with JSON. No sessions,
 * no server-sent events; tools are plain request/response.
 */
import { findTool, isFailedApiResult, toolsFor, type ToolContext } from './tools'
import type { McpScope } from './oauth-store'

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
export const SERVER_INFO = { name: 'herewoven', title: 'Herewoven', version: '1.0.0' }

const ABOUT = 'Herewoven is a private family planner. You act as the signed-in parent, with the same rules as the app. Start with get_household to learn member ids.'
const INSTRUCTIONS: Record<McpScope, string> = {
  directory: `${ABOUT} Use the tools for chores, calendar, lists, notes and meals. Ask the user before deleting anything.`,
  full: [
    ABOUT,
    'Use the named tools for chores, calendar, lists, notes, messages and meals.',
    'For anything else (budget, rewards, recipes, inventory, projects, pickups, medications, settings, and more) use list_api_endpoints, then describe_api_endpoint, then call_api.',
    'Ask the user before sending messages, deleting anything or changing household settings.',
  ].join(' '),
}

type JsonRpcId = string | number | null
interface JsonRpcRequest {
  jsonrpc?: unknown
  id?: JsonRpcId
  method?: unknown
  params?: unknown
}

type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string; data?: unknown } }

const ok = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result })
const fail = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } })

function isNotification(msg: JsonRpcRequest): boolean {
  return !('id' in msg) || msg.id === undefined
}

async function handleOne(msg: unknown, ctx: ToolContext): Promise<JsonRpcResponse | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, 'Invalid Request')
  const req = msg as JsonRpcRequest
  // A response from the client (no method) or a notification needs no reply.
  if (typeof req.method !== 'string') return isNotification(req) ? null : fail(req.id ?? null, -32600, 'Invalid Request')
  if (isNotification(req)) return null
  const id = req.id ?? null
  const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>

  switch (req.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      return ok(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS[ctx.scope],
      })
    }
    case 'ping':
      return ok(id, {})
    case 'tools/list':
      return ok(id, {
        tools: toolsFor(ctx.scope).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.annotations ? { annotations: t.annotations } : {}),
        })),
      })
    case 'tools/call': {
      const tool = findTool(params.name, ctx.scope)
      if (!tool) return fail(id, -32602, `Unknown tool: ${String(params.name)}`)
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {}
      try {
        const result = await tool.run(args, ctx)
        const isError = isFailedApiResult(result)
        return ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          ...(result && typeof result === 'object' && !Array.isArray(result) ? { structuredContent: result } : {}),
          isError,
        })
      } catch {
        return ok(id, { content: [{ type: 'text', text: 'The tool failed. Please try again.' }], isError: true })
      }
    }
    case 'resources/list':
      return ok(id, { resources: [] })
    case 'resources/templates/list':
      return ok(id, { resourceTemplates: [] })
    case 'prompts/list':
      return ok(id, { prompts: [] })
    default:
      return fail(id, -32601, `Method not found: ${req.method}`)
  }
}

/**
 * Handle one POST body. Returns the JSON to send, or null when the body held
 * only notifications/responses (answer 202 Accepted with no body).
 */
export async function handleMcpMessage(body: unknown, ctx: ToolContext): Promise<unknown | null> {
  if (Array.isArray(body)) {
    if (body.length === 0) return fail(null, -32600, 'Invalid Request')
    const replies = (await Promise.all(body.slice(0, 20).map((m) => handleOne(m, ctx)))).filter((r): r is JsonRpcResponse => r !== null)
    return replies.length ? replies : null
  }
  return handleOne(body, ctx)
}
