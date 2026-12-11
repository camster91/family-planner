import { formatReport, pickSessions, runStage, STAGES } from '../engine'
import type { FetchLike, LoadRun, RunStageOptions } from '../engine'
import type {
  LoadHousehold,
  LoadReport,
  LoadSession,
  Role,
  ScenarioContext,
  ScenarioDefinition,
  ScenarioName,
  ScenarioOutcome,
  StagePlan,
} from '../types'

const ANCHOR = Date.parse('2026-01-05T12:00:00.000Z')
const ORIGIN = 'http://localhost:3000'

// ---------------------------------------------------------------------------
// Virtual clock: sleep registers a timer; run() fires timers in order once the
// microtask queue is idle, so a 10-minute stage takes milliseconds.

interface Timer {
  at: number
  seq: number
  resolve(): void
}

class VirtualClock {
  t = ANCHOR
  private timers: Timer[] = []
  private seq = 0

  now = (): number => this.t

  sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'))
      const timer: Timer = { at: this.t + Math.max(0, ms), seq: this.seq++, resolve }
      this.timers.push(timer)
      signal?.addEventListener(
        'abort',
        () => {
          this.timers = this.timers.filter((x) => x !== timer)
          reject(new DOMException('aborted', 'AbortError'))
        },
        { once: true },
      )
    })

  async run<T>(promise: Promise<T>): Promise<T> {
    let done = false
    let value: T | undefined
    let error: unknown
    let failed = false
    promise.then(
      (v) => {
        done = true
        value = v
      },
      (e) => {
        done = true
        failed = true
        error = e
      },
    )
    while (!done) {
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r))
      if (done) break
      this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq)
      const next = this.timers.shift()
      if (!next) throw new Error('virtual clock: nothing left to run (deadlock)')
      this.t = Math.max(this.t, next.at)
      next.resolve()
    }
    if (failed) throw error
    return value as T
  }
}

function fakeResponse(status: number, body: string, contentType = 'application/json'): Response {
  const bytes = new TextEncoder().encode(body)
  return {
    status,
    headers: new Headers({ 'content-type': contentType }),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as Response
}

interface FetchCall {
  url: string
  init: RequestInit
}

/** Fake fetch: waits `latency` virtual ms (abortable), then answers with `status(call)`. */
function fakeFetch(clock: VirtualClock, opts: { latency?: number; status?: (n: number) => number } = {}) {
  const calls: FetchCall[] = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init })
    await clock.sleep(opts.latency ?? 50, init.signal ?? undefined)
    const status = opts.status ? opts.status(calls.length) : 200
    return fakeResponse(status, JSON.stringify({ ok: status < 400 }))
  }
  return { fetch, calls }
}

// ---------------------------------------------------------------------------
// Fixtures.

function household(i: number, sentinel = false): LoadHousehold {
  const id = `hh_${i}`
  const account = (key: string, role: Role) => ({
    id: `${id}_${key}`,
    email: `${key}.${i}@example.test`,
    role,
    name: `${key} ${i}`,
  })
  return {
    id,
    profile: 'ordinary',
    sentinel,
    marker: `MARK${i}${sentinel ? 'S' : ''}`,
    accounts: {
      parent1: account('parent1', 'parent'),
      parent2: account('parent2', 'parent'),
      teen: account('teen', 'teen'),
      child: account('child', 'child'),
    },
    listIds: [],
    sharedListId: `${id}_list`,
    choreIds: [],
    inventoryItemIds: [],
    recipeIds: [],
    projectIds: [],
  }
}

function households(n: number, sentinelEvery = 0): LoadHousehold[] {
  return Array.from({ length: n }, (_, i) => household(i, sentinelEvery > 0 && i % sentinelEvery === 0))
}

function sessionsFor(plan: StagePlan, hs: LoadHousehold[], seed = 'seed-1'): LoadSession[] {
  return pickSessions(hs, plan, seed).map((p) => ({ ...p, cookie: `session_token=tok-${p.label}` }))
}

function plan(overrides: Partial<StagePlan>): StagePlan {
  return { ...STAGES.smoke, ...overrides }
}

function scenario(
  name: ScenarioName,
  run: (ctx: ScenarioContext) => Promise<{ outcome: ScenarioOutcome; note?: string }>,
  extra: Partial<ScenarioDefinition> = {},
): ScenarioDefinition {
  return { name, weight: 100, roles: ['parent', 'teen', 'child'], run, ...extra }
}

/** A scenario that makes one GET and reports ok/failed/unknown from it. */
const oneRequest = (name: ScenarioName = 'today', route = 'GET /api/today', path = '/api/today') =>
  scenario(name, async (ctx) => {
    const r = await ctx.request(route, { path })
    if (r.failed) return { outcome: 'unknown' }
    return { outcome: r.status < 400 ? 'ok' : 'failed' }
  })

function options(
  clock: VirtualClock,
  rest: Partial<RunStageOptions> & Pick<RunStageOptions, 'plan' | 'sessions' | 'scenarios' | 'fetch'>,
): RunStageOptions {
  return { seed: 'seed-1', origin: ORIGIN, now: clock.now, sleep: clock.sleep, ...rest }
}

function withDataset(run: LoadRun): LoadReport {
  return {
    ...run,
    source: 'abc1234',
    serverBuild: null,
    dataset: {
      version: '1',
      seed: 'seed-1',
      anchor: '2026-01-05T12:00:00.000Z',
      households: { ordinary: 1, calendar: 0, grocery: 0, history: 0 },
      sentinels: 0,
      counts: {},
    },
  }
}

// ---------------------------------------------------------------------------

describe('STAGES', () => {
  it('matches the capacity model', () => {
    expect(STAGES.reference).toMatchObject({ trafficHouseholds: 2, sessions: 1, warmupMs: 60_000, measuredMs: 180_000 })
    expect(STAGES.beta).toMatchObject({ trafficHouseholds: 5, sessions: 10, warmupMs: 120_000, measuredMs: 600_000 })
    expect(STAGES.contention).toMatchObject({ trafficHouseholds: 20, sessions: 50, hot: true })
    expect(STAGES.ceiling).toMatchObject({ trafficHouseholds: 50, sessions: 100, hot: false })
    expect(STAGES.smoke).toMatchObject({ trafficHouseholds: 2, sessions: 4, warmupMs: 10_000, measuredMs: 30_000 })
    for (const p of Object.values(STAGES)) {
      expect(p).toMatchObject({ thinkMs: [2000, 5000], requestTimeoutMs: 15_000, scenarioTimeoutMs: 60_000 })
    }
  })
})

describe('pickSessions', () => {
  const hs = households(30, 4) // households 0, 4, 8, ... are sentinels

  it('gives plan.sessions picks over the first non-sentinel households, with the role mix', () => {
    const picks = pickSessions(hs, STAGES.contention, 'seed-1')
    expect(picks).toHaveLength(50)
    expect(picks.map((p) => p.label).slice(0, 3)).toEqual(['s01', 's02', 's03'])
    expect(picks[49].label).toBe('s50')
    const allowed = hs
      .filter((h) => !h.sentinel)
      .slice(0, 20)
      .map((h) => h.id)
    expect(new Set(picks.map((p) => p.household.id))).toEqual(new Set(allowed))
    expect(picks.every((p) => !p.household.sentinel)).toBe(true)
    const roles = picks.map((p) => p.account.role)
    expect(roles.filter((r) => r === 'parent')).toHaveLength(30)
    expect(roles.filter((r) => r === 'teen').length).toBeGreaterThanOrEqual(12)
    expect(roles.filter((r) => r === 'teen').length).toBeLessThanOrEqual(13)
    expect(roles.filter((r) => r === 'child').length).toBeGreaterThanOrEqual(7)
    const parentIds = picks.filter((p) => p.account.role === 'parent').map((p) => p.account.id)
    expect(parentIds.some((id) => id.endsWith('parent2'))).toBe(true)
  })

  it('is deterministic from the seed', () => {
    const a = pickSessions(hs, STAGES.contention, 'seed-1')
    expect(pickSessions(hs, STAGES.contention, 'seed-1')).toEqual(a)
    const b = pickSessions(hs, STAGES.contention, 'seed-2')
    expect(b.map((p) => p.account.role)).not.toEqual(a.map((p) => p.account.role))
  })

  it('refuses when there are too few traffic households', () => {
    expect(() => pickSessions(households(3), STAGES.beta, 's')).toThrow(/needs 5 traffic households/)
  })
})

describe('runStage', () => {
  it('draws scenarios by weight among those the role allows', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock)
    const counts: Record<string, Record<Role, number>> = {}
    const counting = (name: ScenarioName, weight: number, roles: Role[]) =>
      scenario(
        name,
        async (ctx) => {
          counts[name] ??= { parent: 0, teen: 0, child: 0 }
          counts[name][ctx.session.account.role]++
          return { outcome: 'ok' }
        },
        { weight, roles },
      )
    const p = plan({ trafficHouseholds: 5, sessions: 20, warmupMs: 0, measuredMs: 300_000 })
    const run = await clock.run(
      runStage(
        options(clock, {
          plan: p,
          sessions: sessionsFor(p, households(5)),
          fetch,
          scenarios: [counting('identity', 90, ['parent']), counting('chores', 10, ['parent', 'teen', 'child'])],
        }),
      ),
    )
    expect(run.stopReason).toBe('completed')
    expect(counts.identity.teen + counts.identity.child).toBe(0)
    expect(counts.chores.teen + counts.chores.child).toBeGreaterThan(0)
    const parentShare = counts.identity.parent / (counts.identity.parent + counts.chores.parent)
    expect(parentShare).toBeGreaterThan(0.85)
    expect(parentShare).toBeLessThan(0.95)
  })

  it('counts only scenarios that start inside the measured window', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock, { latency: 3000 })
    const starts: number[] = []
    const p = plan({ warmupMs: 10_000, measuredMs: 30_000 })
    const sc = scenario('today', async (ctx) => {
      starts.push(ctx.now())
      await ctx.request('GET /api/today', { path: '/api/today' })
      return { outcome: 'ok' }
    })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(2)), fetch, scenarios: [sc] })),
    )
    const warmupEnd = ANCHOR + 10_000
    const inWindow = starts.filter((t) => t >= warmupEnd && t < warmupEnd + 30_000)
    expect(starts.filter((t) => t < warmupEnd).length).toBeGreaterThan(0)
    expect(run.measured.scenarioStarts).toBe(inWindow.length)
    expect(run.measured.byScenario.today.starts).toBe(inWindow.length)
    expect(run.measured.byRoute['GET /api/today'].latency.count).toBe(inWindow.length)
    expect(run.measured.byRoute['GET /api/today'].latency.p50).toBe(3000)
    expect(run.measured.byOutcome.ok).toBe(inWindow.length)
    expect(run.measured.byRole.parent + run.measured.byRole.teen + run.measured.byRole.child).toBe(inWindow.length)
  })

  it('sends half of starts to the hot households, and notes when hot does not apply', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock)
    const p = plan({ trafficHouseholds: 20, sessions: 50, warmupMs: 0, measuredMs: 120_000, hot: true })
    const sessions = sessionsFor(p, households(20))
    const hotIds = new Set(['hh_0', 'hh_1'])
    let hot = 0
    let total = 0
    const sc = scenario('today', async (ctx) => {
      total++
      if (hotIds.has(ctx.session.household.id)) hot++
      await ctx.request('GET /api/today', { path: '/api/today' })
      return { outcome: 'ok' }
    })
    const run = await clock.run(runStage(options(clock, { plan: p, sessions, fetch, scenarios: [sc] })))
    expect(total).toBeGreaterThan(200)
    expect(hot / total).toBeGreaterThan(0.4)
    expect(hot / total).toBeLessThan(0.6)
    expect(run.notes.join('\n')).toMatch(/first 2 of 20 households/)

    const clock2 = new VirtualClock()
    const p2 = plan({ trafficHouseholds: 5, sessions: 10, hot: true })
    const run2 = await clock2.run(
      runStage(
        options(clock2, {
          plan: p2,
          sessions: sessionsFor(p2, households(5)),
          fetch: fakeFetch(clock2).fetch,
          scenarios: [sc],
        }),
      ),
    )
    expect(run2.notes.join('\n')).toMatch(/not applicable/)
  })

  it.each([false, true])('never runs two scenarios at once for one session (hot=%s)', async (hotPlan) => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock, { latency: 4000 })
    const active = new Set<string>()
    let overlaps = 0
    let peak = 0
    const sc = scenario('today', async (ctx) => {
      if (active.has(ctx.session.label)) overlaps++
      active.add(ctx.session.label)
      peak = Math.max(peak, active.size)
      await ctx.request('GET /api/today', { path: '/api/today' })
      await ctx.request('GET /api/today', { path: '/api/today' })
      active.delete(ctx.session.label)
      return { outcome: 'ok' }
    })
    const p = plan({ trafficHouseholds: 10, sessions: 30, warmupMs: 0, measuredMs: 60_000, hot: hotPlan })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(10)), fetch, scenarios: [sc] })),
    )
    expect(overlaps).toBe(0)
    expect(peak).toBeGreaterThan(1)
    expect(run.measured.maxInFlightRequests).toBeLessThanOrEqual(30)
  })

  it('turns a request past its deadline into failed, status 0', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock, { latency: 20_000 })
    const results: Array<{ status: number; failed: boolean; ms: number }> = []
    const sc = scenario('today', async (ctx) => {
      const r = await ctx.request('GET /api/today', { path: '/api/today' })
      results.push({ status: r.status, failed: r.failed, ms: r.ms })
      return { outcome: r.failed ? 'unknown' : 'ok' }
    })
    const p = plan({ sessions: 1, warmupMs: 0, measuredMs: 30_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(2)), fetch, scenarios: [sc] })),
    )
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((r) => r.failed && r.status === 0 && r.ms === 15_000)).toBe(true)
    expect(run.measured.byOutcome.unknown).toBe(results.length)
    expect(run.measured.byRoute['GET /api/today'].statuses).toEqual({ failed: results.length })
  })

  it('stops with scenario-timeout when a scenario passes its 60 s deadline', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock)
    let calls = 0
    const sc = scenario('assistant', async (ctx) => {
      calls++
      await clock.sleep(10 * 60_000, ctx.signal).catch(() => undefined)
      return { outcome: 'ok' }
    })
    const p = plan({ sessions: 2, warmupMs: 0, measuredMs: 300_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(2)), fetch, scenarios: [sc] })),
    )
    expect(run.stopReason).toBe('scenario-timeout')
    expect(run.measured.byOutcome.unknown).toBeGreaterThanOrEqual(1)
    expect(calls).toBe(2)
    expect(clock.t - ANCHOR).toBeLessThan(70_000)
  })

  it('counts a thrown scenario as failed and keeps only a count bucket', async () => {
    const clock = new VirtualClock()
    const sc = scenario('chores', async () => {
      throw new TypeError('secret detail about hh_0_parent1')
    })
    const p = plan({ sessions: 1, warmupMs: 0, measuredMs: 20_000 })
    const run = await clock.run(
      runStage(
        options(clock, {
          plan: p,
          sessions: sessionsFor(p, households(2)),
          fetch: fakeFetch(clock).fetch,
          scenarios: [sc],
        }),
      ),
    )
    expect(run.measured.byOutcome.failed).toBe(run.measured.scenarioStarts)
    expect(run.notes.join('\n')).toMatch(/chores: scenario threw TypeError \(x\d+\)/)
    expect(JSON.stringify(run)).not.toContain('secret detail')
  })

  it('stops at once on an unsafe outcome', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock)
    const startTimes: number[] = []
    const sc = scenario('groceries', async (ctx) => {
      startTimes.push(ctx.now())
      await ctx.request('GET /api/lists', { path: '/api/lists' })
      return { outcome: startTimes.length === 5 ? 'unsafe' : 'ok' }
    })
    const p = plan({ sessions: 4, warmupMs: 0, measuredMs: 300_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(2)), fetch, scenarios: [sc] })),
    )
    expect(run.stopReason).toBe('unsafe')
    expect(run.measured.byOutcome.unsafe).toBe(1)
    // The unsafe scenario finished 50 ms after the 5th start; nothing started after that.
    expect(Math.max(...startTimes)).toBeLessThanOrEqual(startTimes[4] + 50)
    expect(clock.t - ANCHOR).toBeLessThan(30_000)
  })

  it('stops on error rate after the first measured minute, not before', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock, { status: (n) => (n % 20 === 0 ? 500 : 200) }) // 5% errors
    const p = plan({ trafficHouseholds: 5, sessions: 20, warmupMs: 10_000, measuredMs: 600_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(5)), fetch, scenarios: [oneRequest()] })),
    )
    expect(run.stopReason).toBe('error-rate')
    expect(clock.t - ANCHOR).toBeGreaterThanOrEqual(70_000)
    expect(clock.t - ANCHOR).toBeLessThan(90_000)
    expect(run.notes.join('\n')).toMatch(/Stopped by error rate/)
  })

  it('does not count a 5xx that its scenario expected (unavailable) toward the error rate', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock, { status: (n) => (n % 20 === 0 ? 503 : 200) }) // 5% 503s
    const expects503 = scenario('assistant', async (ctx) => {
      const r = await ctx.request('POST /api/assistant', { method: 'POST', path: '/api/assistant' })
      if (r.failed) return { outcome: 'unknown' }
      if (r.status === 503) return { outcome: 'unavailable' }
      return { outcome: r.status < 400 ? 'ok' : 'failed' }
    })
    const p = plan({ trafficHouseholds: 5, sessions: 20, warmupMs: 10_000, measuredMs: 180_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(5)), fetch, scenarios: [expects503] })),
    )
    expect(run.stopReason).toBe('completed')
    expect(run.measured.byOutcome.unavailable).toBeGreaterThan(0)
  })

  it('does not stop on error rate with fewer than 100 requests in the window', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock, { status: () => 500 })
    const p = plan({ sessions: 2, warmupMs: 0, measuredMs: 180_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(2)), fetch, scenarios: [oneRequest()] })),
    )
    expect(run.stopReason).toBe('completed')
    expect(run.measured.byOutcome.failed).toBeGreaterThan(50)
  })

  it('stops with aborted on an external abort', async () => {
    const clock = new VirtualClock()
    const { fetch } = fakeFetch(clock)
    const ctrl = new AbortController()
    void clock.sleep(25_000).then(() => ctrl.abort())
    const p = plan({ sessions: 4, warmupMs: 10_000, measuredMs: 300_000 })
    const run = await clock.run(
      runStage(
        options(clock, {
          plan: p,
          sessions: sessionsFor(p, households(2)),
          fetch,
          scenarios: [oneRequest()],
          signal: ctrl.signal,
        }),
      ),
    )
    expect(run.stopReason).toBe('aborted')
    expect(clock.t - ANCHOR).toBeLessThan(26_000)
    expect(run.measured.scenarioStarts).toBeGreaterThan(0)
  })

  it('gives scenarios foreign markers, household peers and unique idempotency keys', async () => {
    const clock = new VirtualClock()
    const hs = households(6, 3) // 0 and 3 are sentinels
    const p = plan({ trafficHouseholds: 2, sessions: 4, warmupMs: 0, measuredMs: 10_000 })
    const seen: ScenarioContext[] = []
    const keys: string[] = []
    const sc = scenario('identity', async (ctx) => {
      seen.push(ctx)
      keys.push(ctx.idempotencyKey(), ctx.idempotencyKey())
      return { outcome: 'ok' }
    })
    await clock.run(
      runStage(
        options(clock, {
          plan: p,
          sessions: sessionsFor(p, hs),
          fetch: fakeFetch(clock).fetch,
          scenarios: [sc],
          allHouseholds: hs,
        }),
      ),
    )
    const ctx = seen.find((c) => c.session.household.id === 'hh_1')!
    expect(ctx.foreignMarkers).not.toContain('MARK1')
    expect(ctx.foreignMarkers).toEqual(expect.arrayContaining(['MARK2', 'MARK0S', 'MARK3S']))
    expect(ctx.householdSessions.every((s) => s.household.id === 'hh_1' && s.label !== ctx.session.label)).toBe(true)
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) expect(k).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('sends cookie, CSRF and origin headers, and keeps paths, queries and cookies out of the report', async () => {
    const clock = new VirtualClock()
    const { fetch, calls } = fakeFetch(clock)
    const fakeToken = ['fake', 'tok', 'q7z'].join('-')
    const fakeCookie = ['ck', 'secret', '42'].join('-')
    const hs = households(2)
    const p = plan({ warmupMs: 0, measuredMs: 30_000 })
    const sessions = sessionsFor(p, hs).map((s) => ({ ...s, cookie: `session_token=${fakeCookie}` }))
    const sc = scenario('calendar', async (ctx) => {
      await ctx.request('GET /api/events', { path: `/api/events?token=${fakeToken}&start=2026-01-05` })
      await ctx.request('POST /api/events', {
        method: 'POST',
        path: `/api/events?token=${fakeToken}`,
        body: { title: 'x' },
      })
      if (ctx.random() < 0.3) throw new Error(`boom /api/events?token=${fakeToken}`)
      return { outcome: 'ok', note: `saw /api/events?token=${fakeToken} for ${hs[0].accounts.parent1.email}` }
    })
    const run = await clock.run(runStage(options(clock, { plan: p, sessions, fetch, scenarios: [sc] })))

    const get = calls.find((c) => c.init.method === 'GET')!
    const post = calls.find((c) => c.init.method === 'POST')!
    expect(get.url).toBe(`${ORIGIN}/api/events?token=${fakeToken}&start=2026-01-05`)
    const gh = get.init.headers as Record<string, string>
    const ph = post.init.headers as Record<string, string>
    expect(gh.Cookie).toContain(`session_token=${fakeCookie}`)
    expect(gh.Accept).toBe('application/json, text/html')
    expect(gh['x-forwarded-for']).toBe('127.0.0.1')
    expect(gh.Origin).toBeUndefined()
    expect(get.init.redirect).toBe('manual')
    expect(ph.Origin).toBe(ORIGIN)
    const csrf = /csrf_token=([0-9a-f]+)/.exec(ph.Cookie)![1]
    expect(ph['X-CSRF-Token']).toBe(csrf)
    expect(ph['Content-Type']).toBe('application/json')

    const text = JSON.stringify(run) + formatReport(withDataset(run))
    expect(Object.keys(run.measured.byRoute).sort()).toEqual(['GET /api/events', 'POST /api/events'])
    for (const bad of [fakeToken, fakeCookie, 'token=', '?', 'session_token', '@example.test', csrf, 'hh_0']) {
      expect(text).not.toContain(bad)
    }
  })

  it('reports progress lines without private data', async () => {
    const clock = new VirtualClock()
    const lines: string[] = []
    const p = plan({ warmupMs: 10_000, measuredMs: 30_000 })
    await clock.run(
      runStage(
        options(clock, {
          plan: p,
          sessions: sessionsFor(p, households(2)),
          fetch: fakeFetch(clock).fetch,
          scenarios: [oneRequest()],
          onProgress: (l) => lines.push(l),
        }),
      ),
    )
    expect(lines.length).toBeGreaterThanOrEqual(3)
    expect(lines[0]).toMatch(/^smoke t\+10s/)
    expect(lines.join('\n')).not.toMatch(/\/api|session_token|hh_/)
  })
})

describe('formatReport', () => {
  it('renders the sections, sorts routes by p95 and ends with limits', async () => {
    const clock = new VirtualClock()
    const fetch: FetchLike = async (url, init) => {
      await clock.sleep(url.includes('slow') ? 900 : 20, init.signal ?? undefined)
      return fakeResponse(200, '<html></html>', 'text/html')
    }
    const sc = scenario('today', async (ctx) => {
      const page = await ctx.request('GET /dashboard', { path: '/dashboard' })
      expect(page.text).toBe('<html></html>')
      await ctx.request('GET /api/slow', { path: '/api/slow' })
      return { outcome: 'ok' }
    })
    const p = plan({ warmupMs: 0, measuredMs: 30_000 })
    const run = await clock.run(
      runStage(options(clock, { plan: p, sessions: sessionsFor(p, households(2)), fetch, scenarios: [sc] })),
    )
    const md = formatReport(withDataset(run))
    expect(md).toMatch(/^# Load test: smoke/)
    for (const h of ['## Outcomes', '## Scenarios', '## Routes (sorted by p95)', '## Notes', '## Limits'])
      expect(md).toContain(h)
    expect(md).toMatch(/Stop reason: \*\*completed\*\*/)
    expect(md).toMatch(/Offered load/)
    expect(md.indexOf('| GET /api/slow')).toBeLessThan(md.indexOf('| GET /dashboard'))
    expect(md).toMatch(/Closed-loop load/)
    expect(md).toMatch(/client-side only/)
  })
})
