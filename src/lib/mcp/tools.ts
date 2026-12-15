/**
 * MCP tools. Two kinds, both running app API routes through ./dispatch.ts:
 *
 * - Named tools for the everyday jobs (chores, calendar, lists, notes,
 *   messages, search), with small clear inputs so any AI uses them well.
 * - Three catch-all tools (list_api_endpoints, describe_api_endpoint,
 *   call_api) that reach every other feature: budget, rewards, meals,
 *   recipes, inventory, projects, pickups, medications, settings and more.
 *   The endpoint list is generated from src/app/api, so new features show up
 *   without editing this file.
 */
import { z } from 'zod'
import * as validations from '@/lib/validations'
import type { McpActor } from './oauth-store'
import { callApi, callableRoutes, matchRoute, blockedReason, type ApiCall, type ApiResult } from './dispatch'
import { API_ROUTES } from './api-routes.generated'

type JsonSchema = Record<string, unknown>

export interface ToolContext {
  actor: McpActor
  origin: string
}

export interface McpTool {
  name: string
  title: string
  description: string
  inputSchema: JsonSchema
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
})
const str = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: 'string', description, ...extra })
const int = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: 'integer', description, ...extra })
const queryProp: JsonSchema = {
  type: 'object',
  description: 'Optional query parameters, sent as-is to the endpoint.',
  additionalProperties: { type: ['string', 'number', 'boolean'] },
}

const RETRY_KEY_PROP: JsonSchema = {
  type: 'string',
  pattern: '^[A-Za-z0-9_-]{16,128}$',
  description:
    'Optional. To retry a write whose result you did not get, send the idempotency_key from the first result (or a key you chose for it, 16-128 letters, digits, - or _) so it is not done twice.',
}

/** Copy only the listed keys that the AI actually set. */
function pick(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of keys) if (args[k] !== undefined) out[k] = args[k]
  return out
}

function apiTool(spec: {
  name: string
  title: string
  description: string
  inputSchema: JsonSchema
  readOnly?: boolean
  destructive?: boolean
  build: (args: Record<string, unknown>, actor: McpActor) => ApiCall
}): McpTool {
  // Writes take an optional retry key: if a call's answer is lost, calling
  // again with the idempotency_key from the first try (or one chosen up front)
  // is answered from the app's receipt instead of doing the write twice.
  const inputSchema = spec.readOnly
    ? spec.inputSchema
    : {
        ...spec.inputSchema,
        properties: { ...(spec.inputSchema.properties as Record<string, JsonSchema>), idempotency_key: RETRY_KEY_PROP },
      }
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema,
    annotations: {
      readOnlyHint: Boolean(spec.readOnly),
      destructiveHint: Boolean(spec.destructive),
      idempotentHint: !spec.readOnly,
      openWorldHint: false,
    },
    run: (args, ctx) => {
      const call = spec.build(args, ctx.actor)
      if (!spec.readOnly && typeof args.idempotency_key === 'string') {
        call.headers = { ...(call.headers ?? {}), 'Idempotency-Key': args.idempotency_key }
      }
      return callApi(ctx.actor, call, ctx.origin)
    },
  }
}

const NAMED_TOOLS: McpTool[] = [
  apiTool({
    name: 'get_household',
    title: 'Get household',
    description: 'The household: its name, members (with their ids and roles) and which features are on. Start here to learn people ids.',
    inputSchema: obj({}),
    readOnly: true,
    build: () => ({ method: 'GET', path: '/api/family' }),
  }),
  apiTool({
    name: 'search',
    title: 'Search everything',
    description: 'Search chores, events, lists, notes, recipes and more in the household.',
    inputSchema: obj({ q: str('What to search for.', { minLength: 1 }) }, ['q']),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/search', query: { q: a.q } }),
  }),
  apiTool({
    name: 'get_activity',
    title: 'Recent activity',
    description: 'Recent things that happened in the household (chores done, items added, and so on).',
    inputSchema: obj({ query: queryProp }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/activity', query: a.query as Record<string, unknown> }),
  }),
  apiTool({
    name: 'list_chores',
    title: 'List chores',
    description: 'List chores. Optional filters: status (pending, completed, verified), assigned_to (member id), from/to dates (YYYY-MM-DD).',
    inputSchema: obj({
      status: str('Chore status filter.'),
      assigned_to: str('Member id to filter by.'),
      from: str('First day, YYYY-MM-DD.'),
      to: str('Last day, YYYY-MM-DD.'),
      query: queryProp,
    }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/chores', query: { ...(a.query as object), ...pick(a, ['status', 'assigned_to', 'from', 'to']) } }),
  }),
  apiTool({
    name: 'create_chore',
    title: 'Create a chore',
    description: 'Add a chore for a household member. Use get_household for member ids.',
    inputSchema: obj(
      {
        title: str('What needs doing.', { maxLength: 200 }),
        assigned_to: str('Member id who does it.'),
        due_date: str('When it is due (ISO date or date-time).'),
        points: int('Points earned (0-1000). Default 10.', { minimum: 0, maximum: 1000 }),
        frequency: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly'], description: 'How often. Default once.' },
        weekly_days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: 'For weekly: days 0 (Sun) to 6 (Sat).' },
        difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
        description: str('Optional details.', { maxLength: 1000 }),
      },
      ['title', 'assigned_to', 'due_date'],
    ),
    build: (a) => ({
      method: 'POST',
      path: '/api/chores/create',
      body: pick(a, ['title', 'assigned_to', 'due_date', 'points', 'frequency', 'weekly_days', 'difficulty', 'description']),
    }),
  }),
  apiTool({
    name: 'complete_chore',
    title: 'Mark a chore done',
    description: 'Mark a chore as done.',
    inputSchema: obj({ choreId: str('The chore id.') }, ['choreId']),
    build: (a) => ({ method: 'POST', path: '/api/chores/complete', body: { choreId: a.choreId } }),
  }),
  apiTool({
    name: 'list_events',
    title: 'List calendar events',
    description: 'Calendar events. upcoming=true for events from now on; otherwise recent and current ones. Pass id to get one event.',
    inputSchema: obj({ upcoming: { type: 'boolean' }, id: str('One event id.'), query: queryProp }),
    readOnly: true,
    build: (a) => ({
      method: 'GET',
      path: '/api/events',
      query: { ...(a.query as object), ...(a.upcoming ? { upcoming: 'true' } : {}), ...pick(a, ['id']) },
    }),
  }),
  apiTool({
    name: 'create_event',
    title: 'Add a calendar event',
    description: 'Add an event to the household calendar. For who it is for or repeats, use call_api on POST /api/events (see describe_api_endpoint).',
    inputSchema: obj(
      {
        title: str('Event name.', { maxLength: 200 }),
        start_time: str('Start, ISO date-time with offset, e.g. 2026-12-20T15:00:00-05:00.'),
        end_time: str('End, ISO date-time.'),
        all_day: { type: 'boolean', description: 'True for an all-day event.' },
        location: str('Where.', { maxLength: 200 }),
        description: str('Details.', { maxLength: 1000 }),
        event_type: { type: 'string', enum: ['school', 'sports', 'appointment', 'family', 'work', 'other'] },
      },
      ['title', 'start_time'],
    ),
    build: (a) => ({
      method: 'POST',
      path: '/api/events',
      body: pick(a, ['title', 'start_time', 'end_time', 'all_day', 'location', 'description', 'event_type']),
    }),
  }),
  apiTool({
    name: 'list_lists',
    title: 'List lists',
    description: 'All household lists (groceries, to-dos, shopping and custom). Optional type filter.',
    inputSchema: obj({ type: str('List type, e.g. grocery or todo.') }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/lists', query: pick(a, ['type']) }),
  }),
  apiTool({
    name: 'get_list_items',
    title: 'Get list items',
    description: 'The items on one list.',
    inputSchema: obj({ listId: str('The list id.') }, ['listId']),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/lists/items', query: { listId: a.listId } }),
  }),
  apiTool({
    name: 'create_list',
    title: 'Create a list',
    description: 'Create a new list.',
    inputSchema: obj(
      {
        name: str('List name.', { maxLength: 200 }),
        type: { type: 'string', enum: ['grocery', 'todo', 'wishlist', 'shopping', 'custom'] },
        description: str('Optional description.', { maxLength: 500 }),
      },
      ['name', 'type'],
    ),
    build: (a) => ({ method: 'POST', path: '/api/lists/create', body: pick(a, ['name', 'type', 'description']) }),
  }),
  apiTool({
    name: 'add_list_item',
    title: 'Add to a list',
    description: 'Add an item to a list (for groceries, use the grocery list id from list_lists).',
    inputSchema: obj(
      {
        listId: str('The list id.'),
        content: str('The item.', { maxLength: 500 }),
        quantity: int('How many. Default 1.', { minimum: 1, maximum: 9999 }),
        notes: str('Optional note.', { maxLength: 500 }),
      },
      ['listId', 'content'],
    ),
    build: (a) => ({ method: 'POST', path: '/api/lists/items/create', body: pick(a, ['listId', 'content', 'quantity', 'notes']) }),
  }),
  apiTool({
    name: 'list_notes',
    title: 'List notes',
    description: 'Pinned household notes.',
    inputSchema: obj({}),
    readOnly: true,
    build: () => ({ method: 'GET', path: '/api/notes' }),
  }),
  apiTool({
    name: 'create_note',
    title: 'Pin a note',
    description: 'Pin a note for the household.',
    inputSchema: obj({ title: str('Note title.'), body: str('Note text.') }, ['title']),
    build: (a) => ({ method: 'POST', path: '/api/notes', body: pick(a, ['title', 'body']) }),
  }),
  apiTool({
    name: 'list_messages',
    title: 'Read family messages',
    description: 'Recent family chat messages.',
    inputSchema: obj({ query: queryProp }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/messages', query: a.query as Record<string, unknown> }),
  }),
  apiTool({
    name: 'send_message',
    title: 'Send a family message',
    description: 'Post a message to the family chat as the connected parent. Confirm the wording with the user first.',
    inputSchema: obj({ content: str('The message.', { minLength: 1, maxLength: 5000 }) }, ['content']),
    build: (a, actor) => ({
      method: 'POST',
      path: '/api/messages/send',
      body: {
        content: a.content,
        type: 'text',
        issued_at: new Date().toISOString(),
        expected_user_id: actor.userId,
        expected_family_id: actor.familyId,
        expected_generation: actor.tokenVersion,
      },
    }),
  }),
  apiTool({
    name: 'list_meals',
    title: 'Meal plan',
    description: 'Planned meals for the household.',
    inputSchema: obj({ query: queryProp }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/meals', query: a.query as Record<string, unknown> }),
  }),
]

/** Schemas for routes whose handler validates in a helper the generator cannot see. */
const EXTRA_SCHEMAS: Record<string, Partial<Record<string, string>>> = {
  '/api/chores/create': { POST: 'createChoreSchema' },
  '/api/lists/create': { POST: 'createListSchema' },
  '/api/messages/send': { POST: 'sendMessageSchema' },
}

function schemaToJson(name: string): JsonSchema | null {
  const schema = (validations as Record<string, unknown>)[name]
  if (!(schema instanceof z.ZodType)) return null
  try {
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema
  } catch {
    return null
  }
}

function groupOf(path: string): string {
  return path.split('/')[2] ?? 'other'
}

const CATCH_ALL_TOOLS: McpTool[] = [
  {
    name: 'list_api_endpoints',
    title: 'List every feature',
    description:
      'Lists every app API endpoint the AI can call with call_api, grouped by feature (budget, rewards, recipes, inventory, projects, pickups, medications, settings and more). Use filter to narrow it.',
    inputSchema: obj({ filter: str('Only endpoints whose path or summary contains this text, e.g. "budget".') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args) => {
      const filter = typeof args.filter === 'string' ? args.filter.trim().toLowerCase() : ''
      const groups: Record<string, Array<{ path: string; methods: Record<string, string> }>> = {}
      for (const r of callableRoutes()) {
        const methods: Record<string, string> = {}
        for (const m of r.methods) methods[m] = r.summaries[m] ?? ''
        const text = `${r.path} ${Object.values(methods).join(' ')}`.toLowerCase()
        if (filter && !text.includes(filter)) continue
        ;(groups[groupOf(r.path)] ??= []).push({ path: r.path, methods })
      }
      return {
        how_to_call: 'call_api with method and a concrete path (replace [id] with a real id). Use describe_api_endpoint to see the request body.',
        endpoints: groups,
      }
    },
  },
  {
    name: 'describe_api_endpoint',
    title: 'Describe a feature endpoint',
    description: 'Shows what an endpoint does and the JSON body it accepts (when known), so call_api can be used correctly.',
    inputSchema: obj({ path: str('Endpoint path, e.g. /api/budget/transactions.'), method: str('HTTP method, e.g. POST.') }, ['path']),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args) => {
      const path = typeof args.path === 'string' ? args.path : ''
      const match = API_ROUTES.find((r) => r.path === path) ?? matchRoute(path)?.entry
      if (!match) return { error: `No endpoint ${path}. Use list_api_endpoints.` }
      const blocked = blockedReason(match.path)
      if (blocked) return { path: match.path, available: false, reason: blocked }
      const method = typeof args.method === 'string' ? args.method.toUpperCase() : null
      const names = new Set(match.schemas)
      for (const [m, n] of Object.entries(EXTRA_SCHEMAS[match.path] ?? {})) if (!method || m === method) names.add(n!)
      const bodies: Record<string, JsonSchema> = {}
      for (const n of names) {
        const json = schemaToJson(n)
        if (json) bodies[n] = json
      }
      return {
        path: match.path,
        methods: match.methods,
        summaries: match.summaries,
        request_body_schemas: bodies,
        note:
          Object.keys(bodies).length === 0
            ? 'No body schema is published for this endpoint. GET endpoints take query parameters; if a write fails, the error message says what is missing.'
            : 'Each schema is one the endpoint validates against; pick the one that matches the method (create*/update*/delete*).',
      }
    },
  },
  {
    name: 'call_api',
    title: 'Use any feature',
    description:
      'Calls any app API endpoint as the connected parent, with the same rules as the app. Each write result includes idempotency_key; to retry a write whose result you did not get, call again with that idempotency_key so it is not done twice.',
    inputSchema: obj(
      {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        path: str('Concrete path, e.g. /api/budget/transactions or /api/notes/abc123.'),
        query: queryProp,
        body: { description: 'JSON request body for POST, PUT, PATCH or DELETE.' },
        headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional extra headers some endpoints need.' },
        idempotency_key: RETRY_KEY_PROP,
      },
      ['method', 'path'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    run: (args, ctx) =>
      callApi(
        ctx.actor,
        {
          method: String(args.method),
          path: String(args.path),
          query: args.query as Record<string, unknown> | undefined,
          body: args.body,
          headers: {
            ...((args.headers as Record<string, unknown> | undefined) ?? {}),
            ...(typeof args.idempotency_key === 'string' ? { 'Idempotency-Key': args.idempotency_key } : {}),
          },
        },
        ctx.origin,
      ),
  },
]

export const MCP_TOOLS: McpTool[] = [...NAMED_TOOLS, ...CATCH_ALL_TOOLS]

export function findTool(name: unknown): McpTool | undefined {
  return MCP_TOOLS.find((t) => t.name === name)
}

/** True when a dispatched API result failed, so the tool result is flagged isError. */
export function isFailedApiResult(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && 'ok' in value && (value as ApiResult).ok === false)
}
