/**
 * Shared contract for the local load-test runner (#137, docs/testing/LOAD_TEST.md).
 *
 * Three pieces meet here:
 *   - dataset.ts   builds fabricated households (rows + the handles below);
 *   - engine.ts    runs closed-loop sessions, times requests, applies stop rules
 *                  and builds the report;
 *   - scenarios.ts the eight weighted scenarios, written against `ScenarioContext`.
 *
 * Everything is fabricated and local: the CLI (scripts/load-test.mjs) refuses
 * any non-loopback target. Must stay importable by plain Node type stripping:
 * types only, no runtime imports, no path aliases.
 */

export type HouseholdProfile = 'ordinary' | 'calendar' | 'grocery' | 'history'
export type Role = 'parent' | 'teen' | 'child'

export interface LoadAccount {
  id: string
  email: string
  role: Role
  name: string
}

/** What scenarios need to know about one seeded household. No secrets. */
export interface LoadHousehold {
  id: string
  profile: HouseholdProfile
  /** Sentinels are seeded but never chosen for traffic; their text carries `marker`. */
  sentinel: boolean
  /** Unique text in every human-readable field of this household's rows. */
  marker: string
  accounts: { parent1: LoadAccount; parent2: LoadAccount; teen: LoadAccount; child: LoadAccount }
  /** Ids of rows the scenarios read or write. */
  listIds: string[]
  /** The grocery list two sessions edit at once. */
  sharedListId: string
  choreIds: string[]
  inventoryItemIds: string[]
  recipeIds: string[]
  projectIds: string[]
}

export interface DatasetCounts {
  [table: string]: number
}

export interface DatasetManifest {
  version: string
  seed: string
  /** ISO instant all dates derive from. */
  anchor: string
  households: Record<HouseholdProfile, number>
  sentinels: number
  /** Expected row counts per table after seeding. */
  counts: DatasetCounts
}

export interface LoadDataset {
  manifest: DatasetManifest
  households: LoadHousehold[]
  /** Rows per table, parents before children (foreign keys resolve in order). */
  tables: Array<{ table: string; rows: Array<Record<string, unknown>> }>
}

// ---------------------------------------------------------------------------
// Engine <-> scenarios.

/** One signed-in session the engine drives. */
export interface LoadSession {
  /** Stable label for reports, e.g. "s07". Never an account id or email. */
  label: string
  household: LoadHousehold
  account: LoadAccount
  /** Cookie header value for this session (session_token=...). Never logged. */
  cookie: string
}

export interface RequestSpec {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /** Path plus query, e.g. `/api/events?start=...`. Never reported. */
  path: string
  body?: unknown
  headers?: Record<string, string>
}

export interface RequestResult {
  status: number
  /** Parsed JSON when the response was JSON, else undefined. Transient: never reported. */
  json?: unknown
  /** Raw text when not JSON (HTML pages). Transient: never reported. */
  text?: string
  bytes: number
  ms: number
  /** True when the request timed out or the transport failed (status is 0). */
  failed: boolean
}

export type ScenarioOutcome =
  /** Everything checked out. */
  | 'ok'
  /** An expected refusal (role/capability 403, rate-limit 429, feature off). */
  | 'refused'
  /** The feature or provider is not available locally; nothing was faked. */
  | 'unavailable'
  /** Unexpected status, wrong shape or missing expected data. */
  | 'failed'
  /** Timeout or transport error: the effect is unknown. */
  | 'unknown'
  /** Another household's data showed up, or similar. Stops the run at once. */
  | 'unsafe'

export interface ScenarioContext {
  session: LoadSession
  /** Other traffic sessions of the same household (for shared-list edits). */
  householdSessions: LoadSession[]
  /** Markers of every other household; a response containing one is unsafe. */
  foreignMarkers: string[]
  /** Seeded random in [0, 1). Use this, never Math.random. */
  random(): number
  /** Fresh idempotency key (UUID v4 shape), deterministic from the seed. */
  idempotencyKey(): string
  /** The clock the engine uses (ms). */
  now(): number
  /**
   * Time one request under a fixed route name (e.g. "GET /api/events"). The
   * engine adds the cookie (or `as`'s cookie), Accept, the 15 s deadline and
   * x-forwarded-for, and records the timing under `route`.
   */
  request(route: string, spec: RequestSpec, as?: LoadSession): Promise<RequestResult>
  /** Abort signal for the stage. */
  signal: AbortSignal
}

export interface ScenarioDefinition {
  name: ScenarioName
  /** Share of scenario starts, out of 100. */
  weight: number
  /** Roles allowed to start it; others are skipped when drawing. */
  roles: Role[]
  run(ctx: ScenarioContext): Promise<{ outcome: ScenarioOutcome; note?: string }>
}

export type ScenarioName =
  | 'today'
  | 'calendar'
  | 'groceries'
  | 'inventory'
  | 'chores'
  | 'identity'
  | 'assistant'
  | 'notifications'

// ---------------------------------------------------------------------------
// Stages and report.

export type StageName = 'smoke' | 'reference' | 'beta' | 'contention' | 'ceiling'

export interface StagePlan {
  name: StageName
  trafficHouseholds: number
  sessions: number
  warmupMs: number
  measuredMs: number
  /** Think time between scenario starts, per session. */
  thinkMs: [number, number]
  requestTimeoutMs: number
  scenarioTimeoutMs: number
  /** Send half of scenario starts to the first 10% of households. */
  hot: boolean
}

export interface LatencySummary {
  count: number
  p50: number
  p95: number
  p99: number
  max: number
}

export interface LoadReport {
  version: string
  stage: StageName
  /** Short git sha of the runner source, if known. */
  source: string | null
  /** /api/version build id of the target, if it answered. */
  serverBuild: string | null
  seed: string
  startedAt: string
  finishedAt: string
  stopReason: 'completed' | 'unsafe' | 'error-rate' | 'aborted' | 'scenario-timeout'
  plan: StagePlan
  dataset: DatasetManifest
  measured: {
    scenarioStarts: number
    byOutcome: Record<ScenarioOutcome, number>
    byScenario: Record<string, { starts: number; byOutcome: Record<ScenarioOutcome, number>; duration: LatencySummary }>
    byRoute: Record<string, { latency: LatencySummary; statuses: Record<string, number>; bytes: number }>
    byRole: Record<Role, number>
    maxInFlightRequests: number
    requestsPerSecond: number
    scenariosPerSecond: number
  }
  /** Plain-language notes (e.g. which scenarios were unavailable). */
  notes: string[]
}
