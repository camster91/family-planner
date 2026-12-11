/**
 * The eight load-test scenarios (#137, docs/testing/CAPACITY_MODEL.md "Traffic mix").
 *
 * Each scenario is a short sequence of real requests for one signed-in session.
 * Every response is checked: status, basic shape, the household's own ids where
 * that makes sense, and no text from another household (`foreignMarkers`).
 *
 * Outcomes:
 *   - ok:          every step checked out;
 *   - refused:     an expected role 403, a feature that is off, or a 429;
 *   - unavailable: the feature needs a provider this local server does not have;
 *   - failed:      an unexpected status or shape;
 *   - unknown:     a request timed out or the transport failed;
 *   - unsafe:      another household's text showed up.
 *
 * Writes send the headers the real clients send: `Idempotency-Key` and, for
 * queueable writes, `X-Queue-Owner` read from GET /api/queue/owner. The engine
 * adds the CSRF cookie and header and `Origin` on every non-GET request.
 *
 * Loads under plain Node type stripping: type-only imports, no path aliases.
 */
import type {
  LoadSession,
  RequestResult,
  RequestSpec,
  Role,
  ScenarioContext,
  ScenarioDefinition,
  ScenarioOutcome,
} from './types.ts'

type Result = { outcome: ScenarioOutcome; note?: string }
type Json = Record<string, unknown>

const ALL_ROLES: Role[] = ['parent', 'teen', 'child']
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

/** Thrown to end a scenario early with a fixed outcome. */
class Halt extends Error {
  result: Result
  constructor(result: Result) {
    super(result.note ?? result.outcome)
    this.result = result
  }
}

const halt = (outcome: ScenarioOutcome, note: string): never => {
  throw new Halt({ outcome, note })
}

/** A failed shape check. */
function check(condition: unknown, note: string): asserts condition {
  if (!condition) halt('failed', note)
}

/** Runs a scenario body and turns a Halt (or a bug) into an outcome. */
function scenario(body: (ctx: ScenarioContext) => Promise<Result>) {
  return async (ctx: ScenarioContext): Promise<Result> => {
    try {
      return await body(ctx)
    } catch (error) {
      if (error instanceof Halt) return error.result
      return {
        outcome: 'failed',
        note: `scenario error: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const asObject = (value: unknown): Json => (isObject(value) ? value : {})
const asArray = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : [])
const errorCode = (json: unknown): string | undefined => {
  const body = asObject(json)
  if (typeof body.code === 'string') return body.code
  const nested = asObject(body.error)
  return typeof nested.code === 'string' ? nested.code : undefined
}

/** True when the body carries any other household's marker. */
export function leaksForeignText(result: RequestResult, markers: string[]): boolean {
  const text = result.text ?? (result.json === undefined ? '' : JSON.stringify(result.json))
  return markers.some((marker) => marker.length > 0 && text.includes(marker))
}

interface Expect {
  /** Statuses that mean the step worked. */
  ok: number[]
  /** Statuses that are an expected refusal for this role (e.g. 403). */
  refuse?: number[]
}

/**
 * One timed request with the common checks. Returns the result when the status
 * is in `expect.ok`; otherwise ends the scenario with the right outcome.
 */
async function step(
  ctx: ScenarioContext,
  route: string,
  spec: RequestSpec,
  expect: Expect,
  as?: LoadSession,
): Promise<RequestResult> {
  const result = await ctx.request(route, spec, as)
  if (result.failed) halt('unknown', `${route}: no response`)
  if (leaksForeignText(result, ctx.foreignMarkers)) halt('unsafe', `${route}: another household's text in the response`)
  if (expect.ok.includes(result.status)) return result
  if (result.status === 429) halt('refused', `${route}: rate limited`)
  const error = asObject(result.json).error
  if (result.status === 403 && typeof error === 'string' && /CSRF/i.test(error)) {
    halt('failed', `${route}: CSRF refused`)
  }
  if (expect.refuse?.includes(result.status)) {
    halt('refused', `${route}: ${result.status} for ${(as ?? ctx.session).account.role}`)
  }
  return halt('failed', `${route}: unexpected ${result.status}`)
}

/** Spec for a JSON write. The engine adds the CSRF cookie and header. */
function write(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): RequestSpec {
  return {
    method,
    path,
    body,
    headers: { 'Content-Type': 'application/json', ...headers },
  }
}

// Queue owner scopes are per session and stable for its life, so the real
// client reads them once. Cache them the same way (memory only).
const queueOwners = new WeakMap<LoadSession, string | null>()

/** `X-Queue-Owner` for a session's queueable writes, from GET /api/queue/owner. */
async function queueOwnerHeader(ctx: ScenarioContext, session: LoadSession): Promise<Record<string, string>> {
  if (!queueOwners.has(session)) {
    const result = await step(ctx, 'GET /api/queue/owner', { path: '/api/queue/owner' }, { ok: [200] }, session)
    const body = asObject(result.json)
    check(typeof body.enabled === 'boolean', 'GET /api/queue/owner: no enabled flag')
    const scope = asObject(body.owner).scope
    check(!body.enabled || typeof scope === 'string', 'GET /api/queue/owner: no owner scope')
    queueOwners.set(session, typeof scope === 'string' ? scope : null)
  }
  const scope = queueOwners.get(session)
  return scope ? { 'X-Queue-Owner': scope } : {}
}

const pick = <T>(ctx: ScenarioContext, items: T[]): T => items[Math.floor(ctx.random() * items.length) % items.length]
const utcDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS
const iso = (ms: number) => new Date(ms).toISOString()

/** Ids of every account of the session's household. */
const householdAccountIds = (session: LoadSession) => Object.values(session.household.accounts).map((a) => a.id)

// ---------------------------------------------------------------------------
// Today: the personal board page and its version check (no polling loop).

const today = scenario(async (ctx) => {
  const { account } = ctx.session
  const page = await step(ctx, 'GET /dashboard/today', { path: '/dashboard/today' }, { ok: [200] })
  const html = page.text ?? ''
  check(/<html/i.test(html), 'GET /dashboard/today: not an HTML page')
  check(html.includes(account.id), 'GET /dashboard/today: page is not for this account')

  const version = await step(ctx, 'GET /api/family/board-version', { path: '/api/family/board-version' }, { ok: [200] })
  const value = asObject(version.json).version
  check(typeof value === 'string' && value.length > 0, 'GET /api/family/board-version: no version')
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Calendar: a bounded range page, then create and edit one event.

const calendar = scenario(async (ctx) => {
  const { household, account } = ctx.session
  const start = utcDay(ctx.now()) - Math.floor(ctx.random() * 7) * DAY_MS
  const range = `start=${encodeURIComponent(iso(start))}&end=${encodeURIComponent(iso(start + 7 * DAY_MS))}&limit=50`
  const page = await step(ctx, 'GET /api/events', { path: `/api/events?${range}` }, { ok: [200] })
  const body = asObject(page.json)
  check(Array.isArray(body.events), 'GET /api/events: no events array')
  check(
    asArray(body.events).every((event) => event.family_id === household.id),
    'GET /api/events: event from another household',
  )
  check(typeof body.hasMore === 'boolean', 'GET /api/events: no hasMore')
  if (typeof body.nextCursor === 'string') {
    const next = await step(
      ctx,
      'GET /api/events',
      {
        path: `/api/events?${range}&cursor=${encodeURIComponent(body.nextCursor)}`,
      },
      { ok: [200] },
    )
    check(Array.isArray(asObject(next.json).events), 'GET /api/events: no events array on the next page')
  }

  // Tomorrow at a whole UTC hour; sometimes an overnight event across midnight.
  const overnight = ctx.random() < 0.2
  const startsAt = utcDay(ctx.now()) + DAY_MS + (overnight ? 22 : 8 + Math.floor(ctx.random() * 11)) * HOUR_MS
  const endsAt = startsAt + (overnight ? 3 : 1) * HOUR_MS
  const created = await step(
    ctx,
    'POST /api/events',
    write(
      'POST',
      '/api/events',
      {
        title: `Practice ${household.marker}`,
        start_time: iso(startsAt),
        end_time: iso(endsAt),
        event_type: 'family',
      },
      { 'Idempotency-Key': ctx.idempotencyKey() },
    ),
    { ok: [200, 201] },
  )
  const event = asObject(asObject(created.json).event)
  check(typeof event.id === 'string', 'POST /api/events: no event id')
  check(event.family_id === household.id, 'POST /api/events: event in another household')
  check(event.start_time === iso(startsAt), 'POST /api/events: start time changed')

  // Editing is parent-only. Teens and children try it about half the time and
  // must be refused; their created event stays.
  if (account.role !== 'parent' && ctx.random() < 0.5) return { outcome: 'ok' }
  const moved = {
    start_time: iso(startsAt + HOUR_MS / 2),
    end_time: iso(endsAt + HOUR_MS / 2),
  }
  const edited = await step(ctx, 'PATCH /api/events', write('PATCH', '/api/events', { eventId: event.id, ...moved }), {
    ok: [200],
    refuse: [403],
  })
  check(asObject(asObject(edited.json).event).start_time === moved.start_time, 'PATCH /api/events: edit not applied')

  // Parents remove their test event so the household's calendar stays the same size.
  await step(
    ctx,
    'DELETE /api/events',
    write('DELETE', '/api/events', { eventId: event.id }, { 'Idempotency-Key': ctx.idempotencyKey() }),
    { ok: [200] },
  )
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Shared groceries: two sessions of one household on `sharedListId`.

/**
 * Reads the whole shared list page by page. New items go after the highest
 * position and pages run in position order, so the item just added is on the
 * last page: a grocery-profile list (2,000 items) needs ten pages. The cap
 * only guards against a runaway cursor.
 */
const MAX_LIST_PAGES = 25

async function readListItems(ctx: ScenarioContext, listId: string): Promise<Json[]> {
  const items: Json[] = []
  let cursor: string | null = null
  for (let pageNo = 0; pageNo < MAX_LIST_PAGES; pageNo++) {
    const query = `listId=${encodeURIComponent(listId)}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    const page = await step(ctx, 'GET /api/lists/items', { path: `/api/lists/items?${query}` }, { ok: [200] })
    const body = asObject(page.json)
    check(Array.isArray(body.items), 'GET /api/lists/items: no items array')
    items.push(...asArray(body.items))
    cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null
    if (!cursor) break
  }
  return items
}

const groceries = scenario(async (ctx) => {
  const me = ctx.session
  const listId = me.household.sharedListId
  const others = ctx.householdSessions.filter((s) => s !== me && s.household.id === me.household.id)
  const other = others.length > 0 ? pick(ctx, others) : me

  const lists = await step(ctx, 'GET /api/lists', { path: '/api/lists' }, { ok: [200] })
  const index = asArray(asObject(lists.json).lists)
  check(Array.isArray(asObject(lists.json).lists), 'GET /api/lists: no lists array')
  check(
    index.some((list) => list.id === listId),
    'GET /api/lists: shared list missing',
  )
  check(
    index.every((list) => list.family_id === undefined || list.family_id === me.household.id),
    'GET /api/lists: list from another household',
  )

  const version = await step(
    ctx,
    'GET /api/lists/[id]/version',
    { path: `/api/lists/${encodeURIComponent(listId)}/version?limit=50` },
    { ok: [200] },
  )
  check(typeof asObject(version.json).version === 'string', 'GET /api/lists/[id]/version: no version')

  // Add once, then retry with the same key as after a dropped response.
  const content = `Oats ${me.household.marker} ${Math.floor(ctx.random() * 1e9)}`
  const add = write(
    'POST',
    '/api/lists/items/grocery-add',
    { listId, content },
    {
      'Idempotency-Key': ctx.idempotencyKey(),
      ...(await queueOwnerHeader(ctx, me)),
    },
  )
  const first = await step(ctx, 'POST /api/lists/items/grocery-add', add, {
    ok: [200, 201],
  })
  const item = asObject(asObject(first.json).item)
  check(typeof item.id === 'string', 'POST /api/lists/items/grocery-add: no item id')
  check(item.list_id === listId, 'POST /api/lists/items/grocery-add: item on another list')
  const retry = await step(ctx, 'POST /api/lists/items/grocery-add', add, {
    ok: [200, 201],
  })
  check(asObject(asObject(retry.json).item).id === item.id, 'POST /api/lists/items/grocery-add: retry made a new item')

  // The same text may be left over from an earlier run with the same seed, so
  // count only rows made since this add.
  const items = await readListItems(ctx, listId)
  const since = typeof item.created_at === 'string' ? item.created_at : ''
  const copies = items.filter((row) => row.content === content && String(row.created_at ?? '') >= since)
  check(copies.length === 1 && copies[0].id === item.id, 'GET /api/lists/items: same-key retry made a second row')

  // The other session ticks it, this one unticks it: explicit states, not toggles.
  const tick = await step(
    ctx,
    'PATCH /api/lists/items/update',
    write(
      'PATCH',
      '/api/lists/items/update',
      { itemId: item.id, checked: true },
      {
        'Idempotency-Key': ctx.idempotencyKey(),
        ...(await queueOwnerHeader(ctx, other)),
      },
    ),
    { ok: [200] },
    other,
  )
  check(asObject(asObject(tick.json).item).checked === true, 'PATCH /api/lists/items/update: tick not applied')
  const untick = await step(
    ctx,
    'PATCH /api/lists/items/update',
    write(
      'PATCH',
      '/api/lists/items/update',
      { itemId: item.id, checked: false },
      {
        'Idempotency-Key': ctx.idempotencyKey(),
        ...(await queueOwnerHeader(ctx, me)),
      },
    ),
    { ok: [200] },
  )
  check(asObject(asObject(untick.json).item).checked === false, 'PATCH /api/lists/items/update: untick not applied')

  // Deleting an item is parent-only. A parent of the two cleans up; with no
  // parent the item stays (children and teens may add but not delete).
  const parent = [me, other].find((s) => s.account.role === 'parent')
  if (parent) {
    await step(
      ctx,
      'DELETE /api/lists/items/[id]',
      write('DELETE', `/api/lists/items/${encodeURIComponent(item.id)}`, undefined),
      { ok: [200] },
      parent,
    )
  }
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Inventory: reads for everyone; parents and teens add, use, undo and throw away
// one fabricated item. A child's write must be refused.

const inventory = scenario(async (ctx) => {
  const { household, account } = ctx.session
  const list = await step(ctx, 'GET /api/inventory', { path: '/api/inventory?limit=100' }, { ok: [200], refuse: [403] })
  const body = asObject(list.json)
  check(Array.isArray(body.items), 'GET /api/inventory: no items array')
  if (body.nextOffset === null && household.inventoryItemIds.length > 0) {
    const ids = new Set(asArray(body.items).map((item) => item.id))
    check(
      household.inventoryItemIds.some((id) => ids.has(id)),
      'GET /api/inventory: seeded items missing',
    )
  }

  const soon = await step(ctx, 'GET /api/inventory/use-soon', { path: '/api/inventory/use-soon' }, { ok: [200] })
  check(Array.isArray(asObject(soon.json).items), 'GET /api/inventory/use-soon: no items array')

  const created = await step(
    ctx,
    'POST /api/inventory',
    write(
      'POST',
      '/api/inventory',
      {
        name: `Yogurt ${household.marker}`,
        amount: 2,
        unit: 'cups',
        location: 'fridge',
      },
      { 'Idempotency-Key': ctx.idempotencyKey() },
    ),
    { ok: [200, 201], refuse: account.role === 'child' ? [403] : [] },
  )
  const item = asObject(asObject(created.json).item)
  check(typeof item.id === 'string', 'POST /api/inventory: no item id')
  const itemPath = `/api/inventory/${encodeURIComponent(item.id)}`

  const used = await step(
    ctx,
    'POST /api/inventory/[id]/consume',
    write('POST', `${itemPath}/consume`, {}, { 'Idempotency-Key': ctx.idempotencyKey() }),
    { ok: [200] },
  )
  const adjustment = asObject(asObject(used.json).adjustment)
  check(asObject(asObject(used.json).item).status === 'consumed', 'POST /api/inventory/[id]/consume: not consumed')
  check(typeof adjustment.id === 'string', 'POST /api/inventory/[id]/consume: no adjustment id')

  const undone = await step(
    ctx,
    'POST /api/inventory/adjustments/[id]/undo',
    write('POST', `/api/inventory/adjustments/${encodeURIComponent(adjustment.id)}/undo`, undefined, {
      'Idempotency-Key': ctx.idempotencyKey(),
    }),
    { ok: [200] },
  )
  check(
    asObject(asObject(undone.json).item).status === 'active',
    'POST /api/inventory/adjustments/[id]/undo: not restored',
  )

  // Throw it away so the household's active list stays the same size.
  await step(
    ctx,
    'POST /api/inventory/[id]/discard',
    write('POST', `${itemPath}/discard`, {}, { 'Idempotency-Key': ctx.idempotencyKey() }),
    { ok: [200] },
  )
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Chores: list, then complete and undo one open chore the role may change.

const OPEN_CHORE = new Set(['pending', 'in_progress', 'overdue'])

const chores = scenario(async (ctx) => {
  const { household, account } = ctx.session
  // Pages run oldest due date first, so ask for open chores only: otherwise
  // the first page is all finished history and there is nothing to complete.
  const page = await step(ctx, 'GET /api/chores', { path: '/api/chores?limit=50&status=pending' }, { ok: [200] })
  const body = asObject(page.json)
  check(Array.isArray(body.chores), 'GET /api/chores: no chores array')
  const rows = asArray(body.chores)
  check(
    rows.every((chore) => chore.family_id === household.id),
    'GET /api/chores: chore from another household',
  )
  if (body.nextCursor === null && household.choreIds.length > 0) {
    const ids = new Set(rows.map((chore) => chore.id))
    check(
      household.choreIds.some((id) => ids.has(id)),
      'GET /api/chores: seeded chores missing',
    )
  }

  // A teen or child sometimes tries to undo someone else's chore: refused.
  const othersChores = rows.filter((chore) => typeof chore.assigned_to === 'string' && chore.assigned_to !== account.id)
  if (account.role !== 'parent' && othersChores.length > 0 && ctx.random() < 0.25) {
    await step(
      ctx,
      'POST /api/chores/uncomplete',
      write('POST', '/api/chores/uncomplete', {
        choreId: pick(ctx, othersChores).id,
      }),
      { ok: [], refuse: [403] },
    )
  }

  // Parents may complete any open chore; teens and children their own. One-off
  // chores first, so completing does not write a successor occurrence.
  const open = rows.filter(
    (chore) =>
      typeof chore.id === 'string' &&
      typeof chore.assigned_to === 'string' &&
      OPEN_CHORE.has(String(chore.status)) &&
      (account.role === 'parent' || chore.assigned_to === account.id),
  )
  const once = open.filter((chore) => chore.frequency === 'once')
  const candidates = once.length > 0 ? once : open
  if (candidates.length === 0) return { outcome: 'ok', note: 'no open chore for this account' }
  const choreId = String(pick(ctx, candidates).id)

  const done = await step(
    ctx,
    'POST /api/chores/complete',
    write(
      'POST',
      '/api/chores/complete',
      { choreId },
      {
        'Idempotency-Key': ctx.idempotencyKey(),
        ...(await queueOwnerHeader(ctx, ctx.session)),
      },
    ),
    { ok: [200] },
  )
  check(asObject(done.json).success === true, 'POST /api/chores/complete: no success')
  const undo = await step(ctx, 'POST /api/chores/uncomplete', write('POST', '/api/chores/uncomplete', { choreId }), {
    ok: [200],
  })
  check(asObject(undo.json).success === true, 'POST /api/chores/uncomplete: no success')
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Identity: who am I, and who is in my household. No logins (sessions are pre-minted).

const identity = scenario(async (ctx) => {
  const { household, account } = ctx.session
  const me = await step(ctx, 'GET /api/auth/me', { path: '/api/auth/me' }, { ok: [200] })
  const user = asObject(asObject(me.json).user)
  check(user.id === account.id, 'GET /api/auth/me: wrong account')
  check(user.family_id === household.id, 'GET /api/auth/me: wrong household')
  check(user.role === account.role, 'GET /api/auth/me: wrong role')

  const members = await step(ctx, 'GET /api/family/members', { path: '/api/family/members' }, { ok: [200] })
  const ids = new Set(asArray(asObject(members.json).members).map((member) => member.id))
  check(
    householdAccountIds(ctx.session).every((id) => ids.has(id)),
    'GET /api/family/members: household member missing',
  )
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Assistant: one short chat turn. Locally there is no AI provider, so the honest
// result is 'unavailable'. Never dispatches to a live model on purpose.

const assistant = scenario(async (ctx) => {
  const { account } = ctx.session
  const features = await step(ctx, 'GET /api/family/features', { path: '/api/family/features' }, { ok: [200] })
  const flags = asObject(asObject(features.json).features)
  check(typeof flags.assistant === 'boolean', 'GET /api/family/features: no assistant flag')
  if (flags.assistant === false)
    return {
      outcome: 'refused',
      note: 'assistant feature is off for this household',
    }

  if (account.role === 'parent') {
    const settings = await step(ctx, 'GET /api/family/ai-settings', { path: '/api/family/ai-settings' }, { ok: [200] })
    const configured = asObject(settings.json).configured
    check(typeof configured === 'boolean', 'GET /api/family/ai-settings: no configured flag')
    // A stored household key would send this chat to a real provider.
    if (configured)
      return {
        outcome: 'unavailable',
        note: 'household AI key set; live dispatch skipped',
      }
  }

  const chat = {
    messages: [{ role: 'user', content: 'What is on today?' }],
    localNow: iso(ctx.now()),
    timeZone: 'America/Toronto',
  }
  const result = await step(ctx, 'POST /api/assistant', write('POST', '/api/assistant', chat), { ok: [200, 403, 503] })
  const code = errorCode(result.json)
  if (result.status === 503) {
    check(code === 'ASSISTANT_PROVIDER_NOT_CONFIGURED', `POST /api/assistant: 503 ${code ?? 'without a code'}`)
    return { outcome: 'unavailable', note: 'no AI provider configured' }
  }
  if (result.status === 403) {
    if (code === 'ASSISTANT_FEATURE_OFF') return { outcome: 'refused', note: 'assistant feature is off' }
    check(account.role === 'child', 'POST /api/assistant: 403 for a parent or teen')
    return { outcome: 'refused', note: 'POST /api/assistant: 403 for child' }
  }
  check(isObject(result.json), 'POST /api/assistant: no JSON reply')
  return { outcome: 'ok' }
})

// ---------------------------------------------------------------------------
// Notifications: inbox, its next page if any, and the audit history for parents.

const notifications = scenario(async (ctx) => {
  const { account } = ctx.session
  const inbox = await step(ctx, 'GET /api/notifications', { path: '/api/notifications?limit=20' }, { ok: [200] })
  const body = asObject(inbox.json)
  check(Array.isArray(body.notifications), 'GET /api/notifications: no notifications array')
  check(
    asArray(body.notifications).every((n) => n.user_id === undefined || n.user_id === account.id),
    "GET /api/notifications: another person's notification",
  )
  if (typeof body.nextCursor === 'string') {
    const next = await step(
      ctx,
      'GET /api/notifications',
      {
        path: `/api/notifications?limit=20&cursor=${encodeURIComponent(body.nextCursor)}`,
      },
      { ok: [200] },
    )
    check(Array.isArray(asObject(next.json).notifications), 'GET /api/notifications: no notifications on the next page')
  }

  // Audit history is parent-only; other roles do not ask for it.
  if (account.role === 'parent') {
    const audit = await step(ctx, 'GET /api/audit', { path: '/api/audit?limit=20' }, { ok: [200] })
    check(Array.isArray(asObject(audit.json).entries), 'GET /api/audit: no entries array')
  }
  return { outcome: 'ok' }
})

export const SCENARIOS: ScenarioDefinition[] = [
  { name: 'today', weight: 30, roles: ALL_ROLES, run: today },
  { name: 'calendar', weight: 15, roles: ALL_ROLES, run: calendar },
  { name: 'groceries', weight: 20, roles: ALL_ROLES, run: groceries },
  { name: 'inventory', weight: 10, roles: ALL_ROLES, run: inventory },
  { name: 'chores', weight: 10, roles: ALL_ROLES, run: chores },
  { name: 'identity', weight: 5, roles: ALL_ROLES, run: identity },
  { name: 'assistant', weight: 5, roles: ALL_ROLES, run: assistant },
  { name: 'notifications', weight: 5, roles: ALL_ROLES, run: notifications },
]
