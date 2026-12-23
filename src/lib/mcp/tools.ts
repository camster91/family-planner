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
 *
 * App directories bar catch-all tools, so the address listed there (/mcp) has
 * only the named tools that are not marked `fullOnly`. Messages stay off it
 * too: a family's chat is private.
 */
import { z } from 'zod'
import * as validations from '@/lib/validations'
import type { McpActor, McpScope } from './oauth-store'
import { callApi, callableRoutes, matchRoute, blockedReason, type ApiCall, type ApiResult } from './dispatch'
import { API_ROUTES } from './api-routes.generated'

type JsonSchema = Record<string, unknown>

export interface ToolContext {
  actor: McpActor
  origin: string
  /** Which address the AI app is using. */
  scope: McpScope
}

export interface McpTool {
  name: string
  title: string
  description: string
  inputSchema: JsonSchema
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
  /** Left out of the app-directory address. */
  fullOnly?: boolean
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

const EVENT_TYPE: JsonSchema = { type: 'string', enum: ['school', 'sports', 'appointment', 'family', 'work', 'other'] }

/** Who an event is for, in the shape the events API takes. */
function participants(args: Record<string, unknown>): Record<string, unknown> {
  return Array.isArray(args.people) ? { participants: args.people.map((id) => ({ kind: 'account', id })) } : {}
}

function apiTool(spec: {
  name: string
  title: string
  description: string
  inputSchema: JsonSchema
  readOnly?: boolean
  destructive?: boolean
  /** Reaches other people, not only the household's own data. */
  outside?: boolean
  fullOnly?: boolean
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
    fullOnly: spec.fullOnly,
    annotations: {
      readOnlyHint: Boolean(spec.readOnly),
      destructiveHint: Boolean(spec.destructive),
      idempotentHint: !spec.readOnly,
      openWorldHint: Boolean(spec.outside),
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

/** Search results the app-directory address may show: what its other tools can already read. */
const DIRECTORY_SEARCH_TYPES = new Set(['member', 'event', 'chore', 'list', 'list_item', 'recipe', 'note'])

const NAMED_TOOLS: McpTool[] = [
  {
    name: 'get_household',
    title: 'Get household',
    description: 'The household: its name, members (with their ids and roles) and which features are on. Start here to learn people ids.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (_args, ctx) => {
      const [family, members] = await Promise.all([
        callApi(ctx.actor, { method: 'GET', path: '/api/family' }, ctx.origin),
        callApi(ctx.actor, { method: 'GET', path: '/api/family/members' }, ctx.origin),
      ])
      if (!family.ok || !members.ok) return family.ok ? members : family
      const household = (family.body as { family: Record<string, unknown> }).family
      const people = (members.body as { members: Array<Record<string, unknown>> }).members
      // The listed address never returns the join code or anyone's email.
      const body =
        ctx.scope === 'full'
          ? { ...(family.body as object), members: people }
          : { family: pick(household, ['id', 'name', 'features']), members: people.map((m) => pick(m, ['id', 'name', 'role'])) }
      return { status: 200, ok: true, body } satisfies ApiResult
    },
  },
  {
    name: 'search',
    title: 'Search the household',
    description: 'Search chores, events, lists, notes, recipes and more in the household.',
    inputSchema: obj({ q: str('What to search for.', { minLength: 2, maxLength: 100 }) }, ['q']),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (args, ctx) => {
      const found = await callApi(ctx.actor, { method: 'GET', path: '/api/search', query: { q: args.q } }, ctx.origin)
      if (ctx.scope === 'full' || !found.ok) return found
      const { results } = found.body as { results: Array<{ type: string }> }
      return { ...found, body: { results: results.filter((r) => DIRECTORY_SEARCH_TYPES.has(r.type)) } }
    },
  },
  apiTool({
    name: 'get_activity',
    title: 'Recent activity',
    description: 'Recent things that happened in the household (chores done, items added, and so on).',
    inputSchema: obj({ query: queryProp }),
    readOnly: true,
    fullOnly: true,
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
    }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/chores', query: pick(a, ['status', 'assigned_to', 'from', 'to']) }),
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
    name: 'update_chore',
    title: 'Change a chore',
    description: 'Change a chore: its title, who does it, when it is due, its points or details. Send only what changes.',
    inputSchema: obj(
      {
        choreId: str('The chore id.'),
        title: str('New title.', { maxLength: 200 }),
        assigned_to: str('Member id who does it.'),
        due_date: str('When it is due (ISO date or date-time).'),
        points: int('Points earned (0-1000).', { minimum: 0, maximum: 1000 }),
        description: str('Details.', { maxLength: 1000 }),
      },
      ['choreId'],
    ),
    build: (a) => ({ method: 'PATCH', path: '/api/chores', body: pick(a, ['choreId', 'title', 'assigned_to', 'due_date', 'points', 'description']) }),
  }),
  apiTool({
    name: 'delete_chore',
    title: 'Delete a chore',
    description: 'Delete a chore. This cannot be undone.',
    inputSchema: obj({ choreId: str('The chore id.') }, ['choreId']),
    destructive: true,
    build: (a) => ({ method: 'DELETE', path: '/api/chores', body: { choreId: a.choreId } }),
  }),
  apiTool({
    name: 'list_events',
    title: 'List calendar events',
    description:
      'Calendar events. Send start and end (at most 45 days apart) for a range, upcoming=true for events from now on, or id for one event. With none, recent and current events.',
    inputSchema: obj({
      start: str('Range start, ISO date-time with offset, e.g. 2026-12-20T00:00:00-05:00.'),
      end: str('Range end, ISO date-time with offset.'),
      upcoming: { type: 'boolean', description: 'Events from now on.' },
      id: str('One event id.'),
    }),
    readOnly: true,
    build: (a) => ({
      method: 'GET',
      path: '/api/events',
      query: a.start || a.end ? pick(a, ['start', 'end']) : { ...(a.upcoming ? { upcoming: 'true' } : {}), ...pick(a, ['id']) },
    }),
  }),
  apiTool({
    name: 'create_event',
    title: 'Add a calendar event',
    description: 'Add an event to the household calendar.',
    inputSchema: obj(
      {
        title: str('Event name.', { maxLength: 200 }),
        start_time: str('Start, ISO date-time with offset, e.g. 2026-12-20T15:00:00-05:00.'),
        end_time: str('End, ISO date-time.'),
        all_day: { type: 'boolean', description: 'True for an all-day event.' },
        location: str('Where.', { maxLength: 200 }),
        description: str('Details.', { maxLength: 1000 }),
        event_type: EVENT_TYPE,
        people: { type: 'array', maxItems: 12, items: { type: 'string' }, description: 'Member ids of who it is for.' },
      },
      ['title', 'start_time'],
    ),
    build: (a) => ({
      method: 'POST',
      path: '/api/events',
      body: { ...pick(a, ['title', 'start_time', 'end_time', 'all_day', 'location', 'description', 'event_type']), ...participants(a) },
    }),
  }),
  apiTool({
    name: 'update_event',
    title: 'Change a calendar event',
    description: 'Change one event: its name, time, place, details or who it is for. Send only what changes.',
    inputSchema: obj(
      {
        eventId: str('The event id.'),
        title: str('New name.', { maxLength: 200 }),
        start_time: str('New start, ISO date-time with offset.'),
        end_time: str('New end, ISO date-time with offset.'),
        location: str('Where.', { maxLength: 200 }),
        description: str('Details.', { maxLength: 1000 }),
        event_type: EVENT_TYPE,
        people: { type: 'array', maxItems: 12, items: { type: 'string' }, description: 'Member ids of who it is for. Replaces the current people.' },
      },
      ['eventId'],
    ),
    build: (a) => ({
      method: 'PATCH',
      path: '/api/events',
      body: { ...pick(a, ['eventId', 'title', 'start_time', 'end_time', 'location', 'description', 'event_type']), ...participants(a) },
    }),
  }),
  apiTool({
    name: 'delete_event',
    title: 'Delete a calendar event',
    description: 'Delete one event. Only this date is deleted when the event repeats. This cannot be undone.',
    inputSchema: obj({ eventId: str('The event id.') }, ['eventId']),
    destructive: true,
    build: (a) => ({ method: 'DELETE', path: '/api/events', body: { eventId: a.eventId } }),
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
    name: 'update_list_item',
    title: 'Tick off or change a list item',
    description: 'Tick an item off (checked true), untick it, or change its text, quantity or note.',
    inputSchema: obj(
      {
        itemId: str('The item id.'),
        checked: { type: 'boolean', description: 'True to tick it off, false to untick it.' },
        content: str('New text.', { maxLength: 500 }),
        quantity: int('How many.', { minimum: 1, maximum: 9999 }),
        notes: str('Note.', { maxLength: 500 }),
      },
      ['itemId'],
    ),
    build: (a) => ({ method: 'PATCH', path: '/api/lists/items/update', body: pick(a, ['itemId', 'checked', 'content', 'quantity', 'notes']) }),
  }),
  apiTool({
    name: 'remove_list_item',
    title: 'Remove from a list',
    description: 'Take an item off a list. This cannot be undone.',
    inputSchema: obj({ itemId: str('The item id.') }, ['itemId']),
    destructive: true,
    build: (a) => ({ method: 'DELETE', path: `/api/lists/items/${encodeURIComponent(String(a.itemId))}` }),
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
    fullOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/messages', query: a.query as Record<string, unknown> }),
  }),
  apiTool({
    name: 'send_message',
    title: 'Send a family message',
    description: 'Post a message to the family chat as the connected parent. Confirm the wording with the user first.',
    inputSchema: obj({ content: str('The message.', { minLength: 1, maxLength: 5000 }) }, ['content']),
    outside: true,
    fullOnly: true,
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
    description: 'Planned meals for the household. With no dates, the next 7 days.',
    inputSchema: obj({ start: str('First day, YYYY-MM-DD.'), end: str('Day after the last day, YYYY-MM-DD.') }),
    readOnly: true,
    build: (a) => ({ method: 'GET', path: '/api/meals', query: pick(a, ['start', 'end']) }),
  }),
  apiTool({
    name: 'plan_meal',
    title: 'Plan a meal',
    description: 'Add a meal to the meal plan.',
    inputSchema: obj(
      {
        date: str('The day, YYYY-MM-DD.'),
        meal_type: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack'] },
        recipe_name: str('What you are having.', { maxLength: 200 }),
        notes: str('Optional note.', { maxLength: 2000 }),
        cook_id: str('Member id of who cooks.'),
      },
      ['date', 'meal_type', 'recipe_name'],
    ),
    build: (a) => ({ method: 'POST', path: '/api/meals', body: pick(a, ['date', 'meal_type', 'recipe_name', 'notes', 'cook_id']) }),
  }),
  apiTool({
    name: 'remove_meal',
    title: 'Remove a planned meal',
    description: 'Take a meal off the meal plan. This cannot be undone.',
    inputSchema: obj({ mealId: str('The meal id.') }, ['mealId']),
    destructive: true,
    build: (a) => ({ method: 'DELETE', path: `/api/meals/${encodeURIComponent(String(a.mealId))}`, query: { id: a.mealId } }),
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
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    fullOnly: true,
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
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    fullOnly: true,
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
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    fullOnly: true,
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

const ALL_TOOLS: McpTool[] = [...NAMED_TOOLS, ...CATCH_ALL_TOOLS]
const DIRECTORY_TOOLS = ALL_TOOLS.filter((t) => !t.fullOnly)

export function toolsFor(scope: McpScope): McpTool[] {
  return scope === 'full' ? ALL_TOOLS : DIRECTORY_TOOLS
}

export function findTool(name: unknown, scope: McpScope): McpTool | undefined {
  return toolsFor(scope).find((t) => t.name === name)
}

/** True when a dispatched API result failed, so the tool result is flagged isError. */
export function isFailedApiResult(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && 'ok' in value && (value as ApiResult).ok === false)
}
