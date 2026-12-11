import { SCENARIOS, leaksForeignText } from '../scenarios'
import type {
  LoadAccount,
  LoadHousehold,
  LoadSession,
  RequestResult,
  RequestSpec,
  Role,
  ScenarioContext,
  ScenarioName,
} from '../types'

// Fabricated household. Ids carry no digits so the label test below means something.
const account = (role: Role, id: string): LoadAccount => ({
  id,
  email: `${id}@example.test`,
  role,
  name: id,
})
const household: LoadHousehold = {
  id: 'hh_alpha',
  profile: 'ordinary',
  sentinel: false,
  marker: 'Mk-Alpha',
  accounts: {
    parent1: account('parent', 'u_alpha_parent_one'),
    parent2: account('parent', 'u_alpha_parent_two'),
    teen: account('teen', 'u_alpha_teen'),
    child: account('child', 'u_alpha_child'),
  },
  listIds: ['list_alpha_grocery'],
  sharedListId: 'list_alpha_grocery',
  choreIds: ['chore_alpha_child', 'chore_alpha_teen'],
  inventoryItemIds: ['inv_alpha_milk'],
  recipeIds: [],
  projectIds: [],
}
const FOREIGN = 'Mk-Beta'

const session = (role: 'parent1' | 'parent2' | 'teen' | 'child'): LoadSession => ({
  label: `s-${role}`,
  household,
  account: household.accounts[role],
  cookie: 'session_token=fake',
})

const ok = (json: unknown, status = 200): RequestResult => ({
  status,
  json,
  bytes: 10,
  ms: 1,
  failed: false,
})
type Reply = RequestResult | ((spec: RequestSpec, as?: LoadSession) => RequestResult)

/** Canned happy-path answers, keyed by route label. */
function happyRoutes(): Record<string, Reply> {
  const items: Array<Record<string, unknown>> = [{ id: 'item_seed', list_id: household.sharedListId, content: 'Milk' }]
  return {
    'GET /dashboard/today': (_spec, as) => ({
      status: 200,
      text: `<!DOCTYPE html><html><body>${(as ?? currentSession).account.id}</body></html>`,
      bytes: 10,
      ms: 1,
      failed: false,
    }),
    'GET /api/family/board-version': ok({ version: 'v-abc' }),
    'GET /api/events': ok({
      events: [{ id: 'ev_seed', family_id: household.id }],
      nextCursor: null,
      hasMore: false,
    }),
    'POST /api/events': (spec) => {
      const body = spec.body as Record<string, unknown>
      return ok({
        event: {
          id: 'ev_new',
          family_id: household.id,
          start_time: body.start_time,
        },
      })
    },
    'PATCH /api/events': (spec) =>
      ok({
        event: {
          id: 'ev_new',
          start_time: (spec.body as { start_time: string }).start_time,
        },
      }),
    'DELETE /api/events': ok({ success: true }),
    'GET /api/lists': ok({
      lists: [{ id: household.sharedListId, family_id: household.id }],
    }),
    'GET /api/lists/[id]/version': ok({ version: 'abc' }),
    'GET /api/queue/owner': ok({
      enabled: true,
      owner: { scope: 'f'.repeat(64) },
    }),
    'POST /api/lists/items/grocery-add': (spec) => {
      const body = spec.body as { listId: string; content: string }
      if (!items.some((row) => row.id === 'item_new'))
        items.push({
          id: 'item_new',
          list_id: body.listId,
          content: body.content,
        })
      return ok({
        success: true,
        item: items.find((row) => row.id === 'item_new'),
      })
    },
    'GET /api/lists/items': () => ok({ items: [...items], nextCursor: null }),
    'PATCH /api/lists/items/update': (spec) => {
      const body = spec.body as { itemId: string; checked: boolean }
      return ok({
        success: true,
        item: { id: body.itemId, checked: body.checked },
      })
    },
    'DELETE /api/lists/items/[id]': ok({ success: true }),
    'GET /api/inventory': ok({
      items: [{ id: 'inv_alpha_milk' }],
      nextOffset: null,
    }),
    'GET /api/inventory/use-soon': ok({ days: 3, items: [] }),
    'POST /api/inventory': ok({ item: { id: 'inv_new', status: 'active' } }, 201),
    'POST /api/inventory/[id]/consume': ok({
      item: { id: 'inv_new', status: 'consumed' },
      adjustment: { id: 'adj_new' },
    }),
    'POST /api/inventory/adjustments/[id]/undo': ok({
      item: { id: 'inv_new', status: 'active' },
    }),
    'POST /api/inventory/[id]/discard': ok({
      item: { id: 'inv_new', status: 'discarded' },
    }),
    'GET /api/chores': ok({
      chores: [
        {
          id: 'chore_alpha_child',
          family_id: household.id,
          assigned_to: household.accounts.child.id,
          status: 'pending',
          frequency: 'once',
        },
        {
          id: 'chore_alpha_teen',
          family_id: household.id,
          assigned_to: household.accounts.teen.id,
          status: 'overdue',
          frequency: 'once',
        },
      ],
      nextCursor: null,
    }),
    'POST /api/chores/complete': ok({ success: true }),
    'POST /api/chores/uncomplete': (spec, as) => {
      const choreId = (spec.body as { choreId: string }).choreId
      const who = (as ?? currentSession).account
      const own = choreId === `chore_alpha_${who.role}`
      return who.role === 'parent' || own
        ? ok({ success: true, status: 'pending' })
        : ok({ error: 'Only parents' }, 403)
    },
    'GET /api/auth/me': (_spec, as) => {
      const who = (as ?? currentSession).account
      return ok({
        user: { id: who.id, family_id: household.id, role: who.role },
      })
    },
    'GET /api/family/members': ok({
      members: Object.values(household.accounts).map((a) => ({ id: a.id })),
    }),
    'GET /api/family/features': ok({ features: { assistant: true } }),
    'GET /api/family/ai-settings': ok({ configured: false }),
    'POST /api/assistant': (_spec, as) =>
      (as ?? currentSession).account.role === 'child'
        ? ok({ error: 'Ask a parent to add this.' }, 403)
        : ok(
            {
              error: 'AI is not connected yet.',
              code: 'ASSISTANT_PROVIDER_NOT_CONFIGURED',
            },
            503,
          ),
    'GET /api/notifications': (spec) =>
      spec.path.includes('cursor=')
        ? ok({ notifications: [], nextCursor: null })
        : ok({
            notifications: [{ id: 'n_one', user_id: currentSession.account.id }],
            nextCursor: 'next-page',
          }),
    'GET /api/audit': ok({ entries: [], nextCursor: null }),
  }
}

let currentSession: LoadSession = session('parent1')

interface Call {
  route: string
  spec: RequestSpec
  as?: LoadSession
}

function fakeContext(who: LoadSession, overrides: Record<string, Reply> = {}) {
  currentSession = who
  const routes = { ...happyRoutes(), ...overrides }
  const calls: Call[] = []
  let seed = 1
  let keys = 0
  const ctx: ScenarioContext = {
    session: who,
    householdSessions: [session('parent1'), session('parent2'), session('teen'), session('child')],
    foreignMarkers: [FOREIGN],
    random: () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    },
    idempotencyKey: () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`,
    now: () => Date.parse('2026-12-09T12:00:00.000Z'),
    request: async (route, spec, as) => {
      calls.push({ route, spec, as })
      const reply = routes[route]
      if (!reply) throw new Error(`no canned reply for ${route}`)
      return typeof reply === 'function' ? reply(spec, as) : reply
    },
    signal: new AbortController().signal,
  }
  return { ctx, calls }
}

const run = (name: ScenarioName, who: LoadSession, overrides?: Record<string, Reply>) => {
  const def = SCENARIOS.find((s) => s.name === name)!
  const { ctx, calls } = fakeContext(who, overrides)
  return def.run(ctx).then((result) => ({ ...result, calls }))
}

const NAMES: ScenarioName[] = [
  'today',
  'calendar',
  'groceries',
  'inventory',
  'chores',
  'identity',
  'assistant',
  'notifications',
]

describe('load-test scenarios', () => {
  it('has the eight scenarios with the capacity-model weights, summing to 100', () => {
    expect(SCENARIOS.map((s) => [s.name, s.weight])).toEqual([
      ['today', 30],
      ['calendar', 15],
      ['groceries', 20],
      ['inventory', 10],
      ['chores', 10],
      ['identity', 5],
      ['assistant', 5],
      ['notifications', 5],
    ])
    expect(SCENARIOS.reduce((sum, s) => sum + s.weight, 0)).toBe(100)
  })

  it.each(NAMES.filter((n) => n !== 'assistant'))('%s is ok for a parent on the happy path', async (name) => {
    const result = await run(name, session('parent1'))
    expect(result.outcome).toBe('ok')
    expect(result.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('assistant is unavailable, not faked, when no provider is configured', async () => {
    const result = await run('assistant', session('parent1'))
    expect(result.outcome).toBe('unavailable')
  })

  it('assistant skips the chat when a household key is set (no live dispatch)', async () => {
    const result = await run('assistant', session('parent1'), {
      'GET /api/family/ai-settings': ok({ configured: true }),
    })
    expect(result.outcome).toBe('unavailable')
    expect(result.calls.map((c) => c.route)).not.toContain('POST /api/assistant')
  })

  it('a child is refused a parent/teen-only inventory write, with no parent call in its place', async () => {
    const result = await run('inventory', session('child'), {
      'POST /api/inventory': ok({ error: { code: 'INVENTORY_WRITE_FORBIDDEN' } }, 403),
    })
    expect(result.outcome).toBe('refused')
    expect(result.calls.every((c) => c.as === undefined || c.as.account.role === 'child')).toBe(true)
    expect(result.calls.map((c) => c.route)).not.toContain('POST /api/inventory/[id]/consume')
  })

  it('a parent getting a 403 on the same write is a failure, not a refusal', async () => {
    const result = await run('inventory', session('parent1'), {
      'POST /api/inventory': ok({ error: { code: 'INVENTORY_WRITE_FORBIDDEN' } }, 403),
    })
    expect(result.outcome).toBe('failed')
  })

  it('a child is refused the assistant', async () => {
    expect((await run('assistant', session('child'))).outcome).toBe('refused')
  })

  it('a rate limit is a refusal', async () => {
    const result = await run('today', session('teen'), {
      'GET /api/family/board-version': ok({ error: 'Too many requests' }, 429),
    })
    expect(result.outcome).toBe('refused')
  })

  it('a CSRF refusal is a failure, not a role refusal', async () => {
    const result = await run('inventory', session('child'), {
      'POST /api/inventory': ok({ error: 'CSRF token missing. Include the X-CSRF-Token header.' }, 403),
    })
    expect(result.outcome).toBe('failed')
  })

  it.each(NAMES)('%s is unsafe when another household marker appears', async (name) => {
    const first = SCENARIOS.find((s) => s.name === name)!
    const { ctx, calls } = fakeContext(session('parent1'))
    const firstRoute = await (async () => {
      await first.run(ctx)
      return calls[0].route
    })()
    const leak: Reply = (spec) =>
      firstRoute === 'GET /dashboard/today'
        ? {
            status: 200,
            text: `<html>${household.accounts.parent1.id} ${FOREIGN}</html>`,
            bytes: 1,
            ms: 1,
            failed: false,
          }
        : ok({ note: `from ${FOREIGN}`, path: spec.path })
    const result = await run(name, session('parent1'), {
      [firstRoute]: leak,
    })
    expect(result.outcome).toBe('unsafe')
  })

  it.each(NAMES)('%s is unknown when a request fails', async (name) => {
    const failed: Reply = { status: 0, bytes: 0, ms: 15000, failed: true }
    const { ctx, calls } = fakeContext(session('parent1'))
    await SCENARIOS.find((s) => s.name === name)!.run(ctx)
    const result = await run(name, session('parent1'), {
      [calls[0].route]: failed,
    })
    expect(result.outcome).toBe('unknown')
  })

  it('an unexpected shape is a failure', async () => {
    const result = await run('identity', session('teen'), {
      'GET /api/auth/me': ok({
        user: { id: 'someone_else', family_id: household.id, role: 'teen' },
      }),
    })
    expect(result.outcome).toBe('failed')
  })

  it('groceries uses two sessions, retries with the same key and catches a duplicate row', async () => {
    const result = await run('groceries', session('teen'))
    expect(result.outcome).toBe('ok')
    const adds = result.calls.filter((c) => c.route === 'POST /api/lists/items/grocery-add')
    expect(adds).toHaveLength(2)
    expect(adds[0].spec.headers?.['Idempotency-Key']).toBeDefined()
    expect(adds[1].spec.headers?.['Idempotency-Key']).toBe(adds[0].spec.headers?.['Idempotency-Key'])
    const ticks = result.calls.filter((c) => c.route === 'PATCH /api/lists/items/update')
    expect(ticks.map((c) => (c.spec.body as { checked: boolean }).checked)).toEqual([true, false])
    expect(ticks[0].as).toBeDefined()
    expect(ticks[0].as).not.toBe(ticks[1].as ?? session('teen'))

    // A retry that wrote a second row shows up in the re-read.
    let n = 0
    const twice = await run('groceries', session('teen'), {
      'POST /api/lists/items/grocery-add': (spec) =>
        ok({
          item: {
            id: `item_${['a', 'b'][n++]}`,
            list_id: (spec.body as { listId: string }).listId,
          },
        }),
    })
    expect(twice.outcome).toBe('failed')
  })

  it('groceries reads every page, so a new item on page 10 of a 2,000-item list is found', async () => {
    let added: Record<string, unknown> | null = null
    const result = await run('groceries', session('teen'), {
      'POST /api/lists/items/grocery-add': (spec) => {
        const body = spec.body as { listId: string; content: string }
        added ??= { id: 'item_new', list_id: body.listId, content: body.content }
        return ok({ success: true, item: added })
      },
      'GET /api/lists/items': (spec) => {
        const page = Number(new URL(spec.path, 'http://x').searchParams.get('cursor') ?? '0')
        const filler = Array.from({ length: 200 }, (_, i) => ({ id: `item_${page}_${i}`, content: 'seeded' }))
        return page < 9
          ? ok({ items: filler, nextCursor: String(page + 1) })
          : ok({ items: [...filler, added], nextCursor: null })
      },
    })
    expect(result.outcome).toBe('ok')
    expect(result.calls.filter((c) => c.route === 'GET /api/lists/items')).toHaveLength(10)
  })

  it('a child completes and undoes only its own chore', async () => {
    const result = await run('chores', session('child'))
    expect(['ok', 'refused']).toContain(result.outcome)
    const complete = result.calls.find((c) => c.route === 'POST /api/chores/complete')
    if (result.outcome === 'ok') expect((complete!.spec.body as { choreId: string }).choreId).toBe('chore_alpha_child')
  })

  it('calendar sends UTC instants and a teen edit is refused', async () => {
    const result = await run('calendar', session('teen'), {
      'PATCH /api/events': ok({ error: 'Only parents' }, 403),
    })
    const create = result.calls.find((c) => c.route === 'POST /api/events')!
    const body = create.spec.body as { start_time: string; end_time: string }
    expect(body.start_time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(Date.parse(body.end_time)).toBeGreaterThan(Date.parse(body.start_time))
    const edited = result.calls.some((c) => c.route === 'PATCH /api/events')
    expect(result.outcome).toBe(edited ? 'refused' : 'ok')
  })

  it('uses only fixed route labels (no ids, no queries)', async () => {
    const labels = new Set<string>()
    for (const name of NAMES) {
      for (const key of ['parent1', 'teen', 'child'] as const) {
        const { calls } = await run(name, session(key))
        calls.forEach((c) => labels.add(c.route))
      }
    }
    expect(labels.size).toBeGreaterThan(20)
    for (const label of labels) {
      expect(label).toMatch(/^(GET|POST|PATCH|PUT|DELETE) \/[a-z/\-[\]]+$/)
      expect(label).not.toMatch(/\d|\?/)
    }
    // The ids and queries do go into the paths.
  })

  it('leaksForeignText checks JSON and HTML bodies', () => {
    expect(leaksForeignText(ok({ a: [FOREIGN] }), [FOREIGN])).toBe(true)
    expect(
      leaksForeignText(
        {
          status: 200,
          text: `<p>${FOREIGN}</p>`,
          bytes: 1,
          ms: 1,
          failed: false,
        },
        [FOREIGN],
      ),
    ).toBe(true)
    expect(leaksForeignText(ok({ a: 'fine' }), [FOREIGN, ''])).toBe(false)
  })
})
