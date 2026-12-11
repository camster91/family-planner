/**
 * Load-test engine (#137, docs/testing/CAPACITY_MODEL.md).
 *
 * Pure: fetch, the clock and sleep are injected, so tests drive it with a
 * virtual clock. The CLI (scripts/load-test.mjs) checks the loopback origin,
 * mints cookies and fills in dataset/source/serverBuild.
 *
 * Model: closed loop. Each session runs one scenario at a time, then waits a
 * seeded think time. Only scenarios that START inside the measured window
 * count. Reports hold fixed route labels and counts only: never URLs, query
 * strings, cookies, ids, emails or response content.
 *
 * Must load under plain Node type stripping: `import type` for types, relative
 * `.ts` imports, no enums, namespaces or parameter properties.
 */
import type {
  LatencySummary,
  LoadAccount,
  LoadHousehold,
  LoadReport,
  LoadSession,
  RequestResult,
  RequestSpec,
  Role,
  ScenarioContext,
  ScenarioDefinition,
  ScenarioOutcome,
  StageName,
  StagePlan,
} from './types.ts'

export const LOAD_REPORT_VERSION = '1'

/** Nearest-rank percentile (same rule as src/lib/perf-target.ts). */
function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return NaN
  const sorted = [...samples].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * sorted.length)
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]
}

/** Max stored samples per route and per scenario. Past this, reservoir sampling keeps percentiles fair. */
export const SAMPLE_CAP = 100_000

const MINUTE = 60_000
const THINK: [number, number] = [2_000, 5_000]
const REQUEST_TIMEOUT_MS = 15_000
const SCENARIO_TIMEOUT_MS = 60_000
const PROGRESS_EVERY_MS = 10_000
const ERROR_WINDOW_MS = 60_000
const ERROR_WINDOW_MIN_REQUESTS = 100
const ERROR_RATE_LIMIT = 0.01

function stage(
  name: StageName,
  trafficHouseholds: number,
  sessions: number,
  warmupMs: number,
  measuredMs: number,
  hot = false,
): StagePlan {
  return {
    name,
    trafficHouseholds,
    sessions,
    warmupMs,
    measuredMs,
    thinkMs: [THINK[0], THINK[1]],
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    scenarioTimeoutMs: SCENARIO_TIMEOUT_MS,
    hot,
  }
}

/** Stages from CAPACITY_MODEL.md "Stages and request shape", plus a fast smoke check. */
export const STAGES: Record<StageName, StagePlan> = {
  smoke: stage('smoke', 2, 4, 10_000, 30_000),
  reference: stage('reference', 2, 1, 1 * MINUTE, 3 * MINUTE),
  beta: stage('beta', 5, 10, 2 * MINUTE, 10 * MINUTE),
  contention: stage('contention', 20, 50, 2 * MINUTE, 10 * MINUTE, true),
  ceiling: stage('ceiling', 50, 100, 2 * MINUTE, 10 * MINUTE),
}

const OUTCOMES: ScenarioOutcome[] = ['ok', 'refused', 'unavailable', 'failed', 'unknown', 'unsafe']

// ---------------------------------------------------------------------------
// Seeded randomness.

/** 32-bit string hash (cyrb-style). */
function hash32(text: string, salt = 0): number {
  let h1 = 0xdeadbeef ^ salt
  let h2 = 0x41c6ce57 ^ salt
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h1 ^ h2) >>> 0
}

/** Seeded PRNG in [0, 1) (mulberry32). */
export function seededRandom(seed: string): () => number {
  let a = hash32(seed)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hex(n: number, width: number): string {
  return (n >>> 0).toString(16).padStart(8, '0').slice(-width)
}

/** UUID v4 shape: 74 seeded bits, then a 48-bit counter so every call differs. */
function uuidFrom(seed: string, counter: number): string {
  const a = hash32(`${seed}:${counter}`, 1)
  const b = hash32(`${seed}:${counter}`, 2)
  const c = hash32(`${seed}:${counter}`, 3)
  const timeLow = hex(a, 8)
  const timeMid = hex(b >>> 16, 4)
  const version = '4' + hex(b & 0xfff, 3)
  const variant = ((8 + (c & 0x3)) >>> 0).toString(16) + hex((c >>> 2) & 0xfff, 3)
  const node =
    Math.floor(counter / 0x1000000)
      .toString(16)
      .padStart(6, '0')
      .slice(-6) + hex(counter & 0xffffff, 6)
  return `${timeLow}-${timeMid}-${version}-${variant}-${node}`
}

function seededHex(seed: string, chars: number): string {
  let out = ''
  for (let i = 0; out.length < chars; i++) out += hex(hash32(`${seed}:${i}`, 7), 8)
  return out.slice(0, chars)
}

// ---------------------------------------------------------------------------
// Session picking.

export interface SessionPick {
  label: string
  household: LoadHousehold
  account: LoadAccount
}

/** Role counts for `n` sessions: 60% parent, 25% teen, 15% child, by largest remainder. */
function roleQuota(n: number): Role[] {
  const shares: Array<[Role, number]> = [
    ['parent', 0.6],
    ['teen', 0.25],
    ['child', 0.15],
  ]
  const base = shares.map(([role, share]) => ({
    role,
    count: Math.floor(n * share),
    rest: n * share - Math.floor(n * share),
  }))
  let left = n - base.reduce((sum, b) => sum + b.count, 0)
  for (const b of [...base].sort((x, y) => y.rest - x.rest)) {
    if (left <= 0) break
    b.count++
    left--
  }
  return base.flatMap((b) => Array.from({ length: b.count }, () => b.role))
}

/**
 * The sessions for a stage: `plan.sessions` picks over the first
 * `plan.trafficHouseholds` non-sentinel households (round robin), with a
 * 60/25/15 parent/teen/child mix shuffled by the seed. Parents alternate
 * parent1/parent2 within a household. The CLI mints a cookie per pick.
 */
export function pickSessions(households: LoadHousehold[], plan: StagePlan, seed: string): SessionPick[] {
  const traffic = households.filter((h) => !h.sentinel).slice(0, plan.trafficHouseholds)
  if (traffic.length < plan.trafficHouseholds) {
    throw new Error(
      `stage ${plan.name} needs ${plan.trafficHouseholds} traffic households, dataset has ${traffic.length}`,
    )
  }
  const roles = roleQuota(plan.sessions)
  const rand = seededRandom(`${seed}:pick:${plan.name}`)
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[roles[i], roles[j]] = [roles[j], roles[i]]
  }
  const parentsUsed = new Map<string, number>()
  return roles.map((role, i) => {
    const household = traffic[i % traffic.length]
    let account: LoadAccount
    if (role === 'parent') {
      const used = parentsUsed.get(household.id) ?? 0
      parentsUsed.set(household.id, used + 1)
      account = used % 2 === 0 ? household.accounts.parent1 : household.accounts.parent2
    } else {
      account = household.accounts[role]
    }
    return { label: `s${String(i + 1).padStart(2, '0')}`, household, account }
  })
}

// ---------------------------------------------------------------------------
// Stats.

class Samples {
  values: number[] = []
  count = 0
  max = 0
  capped = false
  private rand: () => number

  constructor(seed: string) {
    this.rand = seededRandom(seed)
  }

  add(v: number): void {
    this.count++
    if (v > this.max) this.max = v
    if (this.values.length < SAMPLE_CAP) {
      this.values.push(v)
      return
    }
    this.capped = true
    const j = Math.floor(this.rand() * this.count)
    if (j < SAMPLE_CAP) this.values[j] = v
  }

  summary(): LatencySummary {
    if (this.count === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 }
    const r = (x: number) => Math.round(x * 10) / 10
    return {
      count: this.count,
      p50: r(percentile(this.values, 50)),
      p95: r(percentile(this.values, 95)),
      p99: r(percentile(this.values, 99)),
      max: r(this.max),
    }
  }
}

function emptyOutcomes(): Record<ScenarioOutcome, number> {
  return { ok: 0, refused: 0, unavailable: 0, failed: 0, unknown: 0, unsafe: 0 }
}

// ---------------------------------------------------------------------------
// runStage.

/** The run part of a LoadReport; the CLI adds dataset, source and serverBuild. */
export type LoadRun = Omit<LoadReport, 'dataset' | 'source' | 'serverBuild'>

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface RunStageOptions {
  plan: StagePlan
  sessions: LoadSession[]
  scenarios: ScenarioDefinition[]
  seed: string
  /** Already-checked loopback origin, e.g. http://localhost:3000. */
  origin: string
  fetch: FetchLike
  /** Wall clock in epoch ms (Date.now). */
  now(): number
  /** Resolve after `ms`; reject or resolve early when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>
  signal?: AbortSignal
  /** Short status line about every 10 s. Counts only, no private data. */
  onProgress?(line: string): void
  /** Every seeded household, sentinels included: their markers join `foreignMarkers`. */
  allHouseholds?: LoadHousehold[]
}

type StopReason = LoadRun['stopReason']

interface ScenarioRun {
  measured: boolean
  closed: boolean
  /** Error-window entries of this run's 5xx or failed requests, judged when the scenario ends. */
  suspect: Array<{ t: number; request: boolean; bad: boolean }>
}

/** Sanitise free text for notes: no query strings, emails, cookies or long ids. */
function cleanNote(text: string): string {
  return text
    .replace(/session_token=\S*/gi, '[cookie]')
    .replace(/\?\S*/g, '')
    .replace(/[^\s@]+@[^\s@]+/g, '[email]')
    .replace(/\b[0-9a-f-]{16,}\b/gi, '[id]')
    .slice(0, 120)
}

function errorName(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err
  return /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error'
}

async function quietSleep(sleep: RunStageOptions['sleep'], ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return
  try {
    await sleep(ms, signal)
  } catch {
    // Aborted: the caller checks its own state.
  }
}

export async function runStage(options: RunStageOptions): Promise<LoadRun> {
  const { plan, sessions, scenarios, seed, origin, now, sleep } = options
  const external = options.signal ?? new AbortController().signal
  const fetchFn = options.fetch

  const startedMs = now()
  const warmupEnd = startedMs + plan.warmupMs
  const end = warmupEnd + plan.measuredMs

  // Internal stop: ends think sleeps and hot-pool waits, but does not abort
  // in-flight scenarios (they settle, bounded by their deadline).
  const stopCtrl = new AbortController()
  const stopSignal = AbortSignal.any([external, stopCtrl.signal])
  let stopReason: StopReason | null = null
  let stoppedAt: number | null = null
  const notes: string[] = []
  const hotPools: SessionPool[] = []
  const stop = (reason: StopReason, note?: string) => {
    if (stopReason) return
    stopReason = reason
    stoppedAt = now()
    if (note) notes.push(note)
    stopCtrl.abort()
    hotPools.forEach((p) => p.wakeAll())
  }
  const onExternalAbort = () => stop('aborted', 'Stopped by an external abort.')
  if (external.aborted) onExternalAbort()
  else external.addEventListener('abort', onExternalAbort, { once: true })

  // Households, markers and household peers.
  const householdOrder: LoadHousehold[] = []
  for (const s of sessions) if (!householdOrder.some((h) => h.id === s.household.id)) householdOrder.push(s.household)
  const markerSource = [...householdOrder, ...(options.allHouseholds ?? [])]
  const foreignMarkersFor = (own: LoadHousehold) => [
    ...new Set(markerSource.filter((h) => h.id !== own.id).map((h) => h.marker)),
  ]
  const csrfTokens = new Map(sessions.map((s) => [s.label, seededHex(`${seed}:csrf:${s.label}`, 64)]))

  // Stats (measured scenarios only).
  const byOutcome = emptyOutcomes()
  const byRole: Record<Role, number> = { parent: 0, teen: 0, child: 0 }
  const byScenario = new Map<
    string,
    { starts: number; byOutcome: Record<ScenarioOutcome, number>; duration: Samples }
  >()
  for (const sc of scenarios) {
    byScenario.set(sc.name, { starts: 0, byOutcome: emptyOutcomes(), duration: new Samples(`${seed}:dur:${sc.name}`) })
  }
  const byRoute = new Map<string, { latency: Samples; statuses: Record<string, number>; bytes: number }>()
  let scenarioStarts = 0
  let measuredRequests = 0
  let inFlight = 0
  let maxInFlight = 0
  const buckets = new Map<string, number>()
  const bump = (key: string) => buckets.set(key, (buckets.get(key) ?? 0) + 1)

  // Error-rate window: every request and scenario end, by completion time. A
  // 5xx or failed request only counts as bad once its scenario ends failed,
  // unknown or unsafe: a scenario may expect it (e.g. 503 when no AI provider
  // is configured locally is `unavailable`, not an outage).
  const window: Array<{ t: number; request: boolean; bad: boolean }> = []
  let windowHead = 0
  const checkErrorRate = () => {
    const t = now()
    while (windowHead < window.length && window[windowHead].t < t - ERROR_WINDOW_MS) windowHead++
    if (windowHead > 1024 && windowHead > window.length / 2) {
      window.splice(0, windowHead)
      windowHead = 0
    }
    if (t < warmupEnd + MINUTE || stopReason) return
    let requests = 0
    let bad = 0
    for (let i = windowHead; i < window.length; i++) {
      if (window[i].request) requests++
      if (window[i].bad) bad++
    }
    if (requests >= ERROR_WINDOW_MIN_REQUESTS && bad / requests > ERROR_RATE_LIMIT) {
      stop(
        'error-rate',
        `Stopped by error rate: ${bad} unexpected results against ${requests} requests in the last 60 s.`,
      )
    }
  }

  let keyCounter = 0
  const idempotencyKey = () => uuidFrom(`${seed}:idem`, keyCounter++)

  const doRequest = async (
    run: ScenarioRun,
    scenarioSignal: AbortSignal,
    route: string,
    spec: RequestSpec,
    session: LoadSession,
  ): Promise<RequestResult> => {
    const method = spec.method ?? 'GET'
    const headers: Record<string, string> = { Accept: 'application/json, text/html' }
    let body: string | undefined
    if (spec.body !== undefined) {
      body = typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body)
      headers['Content-Type'] = 'application/json'
    }
    Object.assign(headers, spec.headers ?? {})
    // The middleware needs a double-submit CSRF token (cookie + X-CSRF-Token)
    // on mutating /api/* requests, and refuses a foreign Origin on pre-auth ones.
    const csrf = csrfTokens.get(session.label) ?? seededHex(`${seed}:csrf:${session.label}`, 64)
    headers.Cookie = /(^|;\s*)csrf_token=/.test(session.cookie)
      ? session.cookie
      : `${session.cookie}; csrf_token=${csrf}`
    headers['x-forwarded-for'] = '127.0.0.1'
    if (method !== 'GET') {
      headers.Origin = origin
      if (!/(^|;\s*)csrf_token=/.test(session.cookie)) headers['X-CSRF-Token'] = csrf
    }

    const deadline = new AbortController()
    const timer = new AbortController()
    void quietSleep(sleep, plan.requestTimeoutMs, timer.signal).then(() => {
      if (!timer.signal.aborted) deadline.abort()
    })
    const tracked = run.measured
    if (tracked) {
      inFlight++
      if (inFlight > maxInFlight) maxInFlight = inFlight
    }
    const t0 = now()
    let result: RequestResult
    try {
      const res = await fetchFn(origin + spec.path, {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.any([deadline.signal, scenarioSignal]),
      })
      const buf = new Uint8Array(await res.arrayBuffer())
      const text = new TextDecoder().decode(buf)
      const ms = now() - t0
      result = { status: res.status, bytes: buf.byteLength, ms, failed: false }
      if (/\bjson\b/i.test(res.headers.get('content-type') ?? '')) {
        try {
          result.json = JSON.parse(text)
        } catch {
          result.text = text
        }
      } else {
        result.text = text
      }
    } catch {
      result = { status: 0, bytes: 0, ms: now() - t0, failed: true }
    } finally {
      timer.abort()
      if (tracked) inFlight--
    }

    if (!run.closed) {
      if (run.measured) {
        measuredRequests++
        let stats = byRoute.get(route)
        if (!stats) {
          stats = { latency: new Samples(`${seed}:route:${route}`), statuses: {}, bytes: 0 }
          byRoute.set(route, stats)
        }
        stats.latency.add(result.ms)
        const key = result.failed ? 'failed' : String(result.status)
        stats.statuses[key] = (stats.statuses[key] ?? 0) + 1
        stats.bytes += result.bytes
      }
      const entry = { t: now(), request: true, bad: false }
      window.push(entry)
      if (result.failed || result.status >= 500) run.suspect.push(entry)
      checkErrorRate()
    }
    return result
  }

  const runScenario = async (session: LoadSession, scenario: ScenarioDefinition, iteration: number): Promise<void> => {
    const start = now()
    const run: ScenarioRun = { measured: start >= warmupEnd && start < end, closed: false, suspect: [] }
    if (run.measured) {
      scenarioStarts++
      byRole[session.account.role]++
    }
    const scenarioDeadline = new AbortController()
    const scenarioSignal = AbortSignal.any([external, scenarioDeadline.signal])
    const ctx: ScenarioContext = {
      session,
      householdSessions: sessions.filter((s) => s.household.id === session.household.id && s.label !== session.label),
      foreignMarkers: foreignMarkersFor(session.household),
      random: seededRandom(`${seed}:run:${session.label}:${iteration}`),
      idempotencyKey,
      now,
      request: (route, spec, as) => doRequest(run, scenarioSignal, route, spec, as ?? session),
      signal: scenarioSignal,
    }

    const timer = new AbortController()
    const timeout = quietSleep(sleep, plan.scenarioTimeoutMs, timer.signal).then(() => 'timeout' as const)
    const work = Promise.resolve()
      .then(() => scenario.run(ctx))
      .then(
        (r) => ({ kind: 'done' as const, outcome: r?.outcome, note: r?.note }),
        (err: unknown) => ({ kind: 'threw' as const, name: errorName(err) }),
      )
    const raced = await Promise.race([work, timeout])
    timer.abort()

    let outcome: ScenarioOutcome
    let timedOut = false
    if (raced === 'timeout') {
      timedOut = true
      outcome = 'unknown'
      scenarioDeadline.abort()
    } else if (raced.kind === 'threw') {
      outcome = 'failed'
      bump(`${scenario.name}: scenario threw ${raced.name}`)
    } else {
      outcome = OUTCOMES.includes(raced.outcome as ScenarioOutcome) ? (raced.outcome as ScenarioOutcome) : 'failed'
      if (raced.note) bump(`${scenario.name} (${outcome}): ${cleanNote(raced.note)}`)
    }
    run.closed = true
    const duration = now() - start

    if (run.measured) {
      byOutcome[outcome]++
      const stats = byScenario.get(scenario.name)!
      stats.starts++
      stats.byOutcome[outcome]++
      stats.duration.add(duration)
    }
    if (outcome === 'failed' || outcome === 'unknown' || outcome === 'unsafe') {
      for (const entry of run.suspect) entry.bad = true
    }
    window.push({ t: now(), request: false, bad: outcome === 'failed' || outcome === 'unknown' })

    const phase = run.measured ? '' : ' (during warmup, not counted)'
    if (outcome === 'unsafe')
      stop('unsafe', `Stopped at once: scenario ${scenario.name} reported an unsafe outcome${phase}.`)
    if (timedOut) {
      stop(
        'scenario-timeout',
        `Stopped: scenario ${scenario.name} passed its ${plan.scenarioTimeoutMs / 1000} s deadline${phase}.`,
      )
      throw new ScenarioTimeout()
    }
    checkErrorRate()
  }

  // Scenario draw by weight among those allowed for the role.
  const drawScenario = (role: Role, rand: () => number): ScenarioDefinition | null => {
    const allowed = scenarios.filter((s) => s.roles.includes(role) && s.weight > 0)
    const total = allowed.reduce((sum, s) => sum + s.weight, 0)
    if (total <= 0) return null
    let r = rand() * total
    for (const s of allowed) {
      r -= s.weight
      if (r < 0) return s
    }
    return allowed[allowed.length - 1]
  }

  // Hot variant: half of starts go to sessions of the first 10% of households.
  const hotApplies = plan.hot && householdOrder.length >= 10
  let hotPool: SessionPool | null = null
  let coldPool: SessionPool | null = null
  if (plan.hot && !hotApplies) {
    notes.push(
      `Hot-household variant: not applicable (needs at least 10 traffic households, run has ${householdOrder.length}).`,
    )
  }
  if (hotApplies) {
    const hotCount = Math.max(1, Math.floor(householdOrder.length / 10))
    const hotIds = new Set(householdOrder.slice(0, hotCount).map((h) => h.id))
    hotPool = new SessionPool(sessions.filter((s) => hotIds.has(s.household.id)))
    coldPool = new SessionPool(sessions.filter((s) => !hotIds.has(s.household.id)))
    hotPools.push(hotPool, coldPool)
    notes.push(
      `Hot-household variant: half of scenario starts went to ${hotPool.size} sessions in the first ${hotCount} of ${householdOrder.length} households.`,
    )
  }

  const think = (rand: () => number) => {
    const [lo, hi] = plan.thinkMs
    const ms = Math.round(lo + rand() * (hi - lo))
    return Math.min(ms, Math.max(0, end - now()))
  }

  const iterations = new Map<string, number>()
  const nextIteration = (label: string) => {
    const n = iterations.get(label) ?? 0
    iterations.set(label, n + 1)
    return n
  }

  const worker = async (index: number): Promise<void> => {
    const rand = seededRandom(`${seed}:worker:${index}`)
    // Stagger the first start across one think time so sessions don't burst together.
    await quietSleep(sleep, Math.round(rand() * plan.thinkMs[1]), stopSignal)
    while (!stopReason && now() < end) {
      let session: LoadSession | null
      let pool: SessionPool | null = null
      if (hotPool && coldPool) {
        pool = rand() < 0.5 && hotPool.size > 0 ? hotPool : coldPool
        session = await pool.acquire(rand, () => Boolean(stopReason))
        if (!session) break
        if (stopReason || now() >= end) {
          pool.release(session)
          break
        }
      } else {
        session = sessions[index]
      }
      const scenario = drawScenario(session.account.role, rand)
      if (!scenario) {
        bump(`role ${session.account.role}: no scenario allowed, start skipped`)
        pool?.release(session)
      } else {
        try {
          await runScenario(session, scenario, nextIteration(session.label))
        } catch (err) {
          if (err instanceof ScenarioTimeout) return // the slot stays busy; the stage is stopping
          throw err
        }
        pool?.release(session)
      }
      await quietSleep(sleep, think(rand), stopSignal)
    }
  }

  // Progress ticker.
  const tickerCtrl = new AbortController()
  const ticker = (async () => {
    if (!options.onProgress) return
    for (;;) {
      await quietSleep(sleep, PROGRESS_EVERY_MS, tickerCtrl.signal)
      if (tickerCtrl.signal.aborted) return
      const t = Math.round((now() - startedMs) / 1000)
      const phase = now() < warmupEnd ? 'warmup' : now() < end ? 'measured' : 'settling'
      const bad = byOutcome.failed + byOutcome.unknown
      options.onProgress(
        `${plan.name} t+${t}s ${phase}: ${scenarioStarts} scenarios, ${measuredRequests} requests, ${bad} failed/unknown, max in-flight ${maxInFlight}`,
      )
    }
  })()

  const workerCount = sessions.length
  try {
    await Promise.all(Array.from({ length: workerCount }, (_, i) => worker(i)))
  } finally {
    tickerCtrl.abort()
    external.removeEventListener('abort', onExternalAbort)
    await ticker
  }

  const finishedMs = now()
  const reason: StopReason = stopReason ?? 'completed'
  const windowEnd = Math.min(Math.max(stoppedAt ?? end, warmupEnd), end)
  const measuredSeconds = (windowEnd - warmupEnd) / 1000
  if (stoppedAt !== null && stoppedAt < warmupEnd) notes.push('Stopped during warmup: no measured results.')

  for (const [key, n] of [...buckets.entries()].sort().slice(0, 50)) notes.push(`${key} (x${n})`)
  const report: LoadRun = {
    version: LOAD_REPORT_VERSION,
    stage: plan.name,
    seed,
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    stopReason: reason,
    plan,
    measured: {
      scenarioStarts,
      byOutcome,
      byScenario: {},
      byRoute: {},
      byRole,
      maxInFlightRequests: maxInFlight,
      requestsPerSecond: measuredSeconds > 0 ? round2(measuredRequests / measuredSeconds) : 0,
      scenariosPerSecond: measuredSeconds > 0 ? round2(scenarioStarts / measuredSeconds) : 0,
    },
    notes,
  }
  for (const [name, s] of byScenario) {
    report.measured.byScenario[name] = { starts: s.starts, byOutcome: s.byOutcome, duration: s.duration.summary() }
    if (s.duration.capped)
      notes.push(`Scenario ${name}: sample cap ${SAMPLE_CAP} hit; percentiles use a random sample.`)
  }
  for (const [route, s] of byRoute) {
    report.measured.byRoute[route] = { latency: s.latency.summary(), statuses: s.statuses, bytes: s.bytes }
    if (s.latency.capped) notes.push(`Route ${route}: sample cap ${SAMPLE_CAP} hit; percentiles use a random sample.`)
  }
  return report
}

function round2(x: number): number {
  return Math.round(x * 100) / 100
}

class ScenarioTimeout extends Error {
  constructor() {
    super('scenario timeout')
    this.name = 'ScenarioTimeout'
  }
}

/** Idle sessions of one hot/cold group. Waiters get the next released session. */
class SessionPool {
  private idle: LoadSession[]
  private waiters: Array<(s: LoadSession | null) => void> = []
  size: number

  constructor(sessions: LoadSession[]) {
    this.idle = [...sessions]
    this.size = sessions.length
  }

  acquire(rand: () => number, stopped: () => boolean): Promise<LoadSession | null> {
    if (stopped()) return Promise.resolve(null)
    if (this.idle.length > 0) {
      const i = Math.floor(rand() * this.idle.length)
      return Promise.resolve(this.idle.splice(i, 1)[0])
    }
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  release(session: LoadSession): void {
    const next = this.waiters.shift()
    if (next) next(session)
    else this.idle.push(session)
  }

  wakeAll(): void {
    for (const w of this.waiters.splice(0)) w(null)
  }
}

// ---------------------------------------------------------------------------
// Markdown report.

function fmtMs(x: number): string {
  return x >= 100 ? String(Math.round(x)) : x.toFixed(1)
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|')
}

/** Short Markdown summary. Fixed labels and counts only: no URLs, ids, emails or cookies. */
export function formatReport(report: LoadReport): string {
  const { plan, measured } = report
  const lines: string[] = []
  const durationS = (Date.parse(report.finishedAt) - Date.parse(report.startedAt)) / 1000
  const meanThinkS = (plan.thinkMs[0] + plan.thinkMs[1]) / 2 / 1000
  const offered = meanThinkS > 0 ? plan.sessions / meanThinkS : 0

  lines.push(`# Load test: ${report.stage}`, '')
  lines.push(`- Stop reason: **${report.stopReason}**`)
  lines.push(
    `- Plan: ${plan.trafficHouseholds} households, ${plan.sessions} sessions, warmup ${plan.warmupMs / 1000} s, measured ${plan.measuredMs / 1000} s, think ${plan.thinkMs[0] / 1000}-${plan.thinkMs[1] / 1000} s${plan.hot ? ', hot' : ''}`,
  )
  lines.push(`- Wall time: ${durationS.toFixed(0)} s (${report.startedAt} to ${report.finishedAt})`)
  lines.push(
    `- Seed: ${cell(report.seed)}${report.source ? `, source ${report.source}` : ''}${report.serverBuild ? `, server build ${report.serverBuild}` : ''}`,
  )
  lines.push(
    `- Offered load: at most ${offered.toFixed(2)} scenarios/s (sessions / mean think time). Actual: ${measured.scenariosPerSecond} scenarios/s, ${measured.requestsPerSecond} requests/s, max ${measured.maxInFlightRequests} requests in flight.`,
  )
  lines.push(
    `- Measured scenario starts: ${measured.scenarioStarts} (parent ${measured.byRole.parent}, teen ${measured.byRole.teen}, child ${measured.byRole.child})`,
    '',
  )

  lines.push('## Outcomes', '', '| Outcome | Count |', '| --- | ---: |')
  for (const o of OUTCOMES) lines.push(`| ${o} | ${measured.byOutcome[o]} |`)
  lines.push('')

  lines.push('## Scenarios', '')
  lines.push(
    '| Scenario | Starts | ok | refused | unavailable | failed | unknown | unsafe | p50 ms | p95 ms | max ms |',
  )
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const [name, s] of Object.entries(measured.byScenario).sort((a, b) => a[0].localeCompare(b[0]))) {
    const o = s.byOutcome
    const d = s.duration
    lines.push(
      `| ${cell(name)} | ${s.starts} | ${o.ok} | ${o.refused} | ${o.unavailable} | ${o.failed} | ${o.unknown} | ${o.unsafe} | ${fmtMs(d.p50)} | ${fmtMs(d.p95)} | ${fmtMs(d.max)} |`,
    )
  }
  lines.push('')

  lines.push('## Routes (sorted by p95)', '')
  lines.push('| Route | Count | p50 ms | p95 ms | p99 ms | max ms | Statuses | KiB |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |')
  const routes = Object.entries(measured.byRoute).sort((a, b) => b[1].latency.p95 - a[1].latency.p95)
  for (const [route, r] of routes) {
    const statuses = Object.entries(r.statuses)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, n]) => `${k}: ${n}`)
      .join(', ')
    const l = r.latency
    lines.push(
      `| ${cell(route)} | ${l.count} | ${fmtMs(l.p50)} | ${fmtMs(l.p95)} | ${fmtMs(l.p99)} | ${fmtMs(l.max)} | ${statuses} | ${(r.bytes / 1024).toFixed(1)} |`,
    )
  }
  if (routes.length === 0) lines.push('| (none) | 0 | | | | | | |')
  lines.push('')

  lines.push('## Notes', '')
  if (report.notes.length === 0) lines.push('- None.')
  for (const n of report.notes) lines.push(`- ${n}`)
  lines.push('')

  lines.push('## Limits', '')
  lines.push(
    'Closed-loop load: each session waits for its scenario to finish before the next, so arrivals drop as the server saturates; low error counts are not proof of high throughput. Timings are client-side only (request sent to body read) on one machine against the local dev server. No server, database or provider metrics were collected.',
  )
  return lines.join('\n') + '\n'
}
