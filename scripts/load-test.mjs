#!/usr/bin/env node
// Local load test (#137). See docs/testing/LOAD_TEST.md.
//
//   npm run load:seed -- --stage beta      # write fabricated households into local D1
//   npm run dev                            # start the local D1 dev server (other terminal)
//   npm run load:test -- --stage beta      # run the stage, write the report
//
// Everything is local and fabricated:
//   - seeding only writes to the local-dev D1 state (wrangler --local, the
//     fabricated database id from scripts/cloudflare/local-dev.mjs);
//   - the run refuses any target that is not loopback (src/lib/perf-target.ts);
//   - sessions are minted with the local dev signing secret, so no logins and
//     no rate-limit bypass are needed;
//   - reports hold route labels, counts and timings only: no URLs, ids,
//     emails, cookies or bodies.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const lib = new URL('../src/lib/', import.meta.url)
const { assertLocalPerfTarget, PerfTargetRefusedError } = await import(new URL('perf-target.ts', lib).href)
const { buildLoadDataset, toSqlStatements, deleteSqlStatements } = await import(new URL('load-test/dataset.ts', lib).href)
const { STAGES, pickSessions, runStage, formatReport } = await import(new URL('load-test/engine.ts', lib).href)

// Same paths and fabricated values as scripts/cloudflare/local-dev.mjs.
const STATE_ROOT = path.resolve(ROOT, process.env.HEREWOVEN_LOCAL_D1_STATE || '.wrangler/local-dev')
const PERSIST = path.join(STATE_ROOT, 'state')
const CONFIG = path.join(STATE_ROOT, 'wrangler.local-dev.json')
const LOCAL_DATABASE_ID = '00000000-0000-0000-0000-00000000d1de'
const LOCAL_JWT_SECRET = 'fabricated-local-d1-dev-jwt-secret-not-production-0123456789'
const WRANGLER = path.join(ROOT, 'node_modules/wrangler/bin/wrangler.js')

const OUT = path.join(ROOT, '.wrangler/load-test')
const DATASET_FILE = path.join(OUT, 'dataset.json')
const SEED = 'herewoven.load.v1'

function usage() {
  console.log(`Usage:
  node scripts/load-test.mjs seed [--stage <name>] [--scale <0..1>] [--profile <ordinary|calendar|grocery|history>]
  node scripts/load-test.mjs run  [--stage <name>]
Stages: ${Object.keys(STAGES).join(', ')}. Target: LOAD_BASE_URL (default http://localhost:3000, loopback only).`)
}

function argument(name) {
  const i = process.argv.indexOf(name)
  return i === -1 ? null : (process.argv[i + 1] ?? null)
}

function fail(message) {
  console.error(`[load] ${message}`)
  process.exit(1)
}

const log = (message) => console.log(`[load] ${message}`)

function stagePlan() {
  const name = argument('--stage') ?? 'smoke'
  const plan = STAGES[name]
  if (!plan) fail(`unknown stage "${name}"`)
  return plan
}

/** 70/10/10/10 from 10 households up; smaller runs use one profile (CAPACITY_MODEL.md). */
function composition(total, profile) {
  const households = { ordinary: 0, calendar: 0, grocery: 0, history: 0 }
  if (profile) {
    if (!(profile in households)) fail(`unknown profile "${profile}"`)
    households[profile] = total
  } else if (total < 10) {
    households.ordinary = total
  } else {
    households.calendar = households.grocery = households.history = Math.round(total / 10)
    households.ordinary = total - 3 * households.calendar
  }
  return households
}

function wrangler(args) {
  return execFileSync(process.execPath, [WRANGLER, ...args], {
    cwd: ROOT,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 600_000,
  })
}

function assertLocalConfig() {
  if (!existsSync(CONFIG)) fail(`no local D1 config at ${path.relative(ROOT, CONFIG)}; run npm run dev:d1:setup first`)
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'))
  const db = config.d1_databases?.[0]
  if (config.account_id || db?.database_id !== LOCAL_DATABASE_ID) {
    fail('local D1 config does not carry the fabricated local database id; refusing to write')
  }
}

async function seed() {
  const plan = stagePlan()
  const scaleArg = argument('--scale')
  const scale = scaleArg === null ? 1 : Number(scaleArg)
  if (!(scale > 0 && scale <= 1)) fail('--scale must be in (0, 1]')
  assertLocalConfig()

  const anchor = new Date()
  // Fabricated, built at run time; never a real credential. Nobody signs in with it.
  const password = ['load', 'test', 'only', String(anchor.getTime())].join('-')
  const passwordHash = await bcrypt.hash(password, 10)
  const households = composition(plan.trafficHouseholds, argument('--profile'))
  const started = Date.now()
  const dataset = buildLoadDataset({ seed: SEED, anchor, households, sentinels: 2, scale, passwordHash })
  const statements = [...deleteSqlStatements(), ...toSqlStatements(dataset)]
  const rows = Object.values(dataset.manifest.counts).reduce((a, b) => a + b, 0)
  log(`built ${dataset.households.length} households, ${rows} rows in ${Date.now() - started} ms`)

  mkdirSync(OUT, { recursive: true })
  const sqlFile = path.join(OUT, 'seed.sql')
  writeFileSync(sqlFile, statements.map((s) => s.trim().replace(/;$/, '') + ';').join('\n'))
  log('writing to local D1 (wrangler --local)')
  wrangler(['d1', 'execute', 'DB', '--local', '--config', CONFIG, '--persist-to', PERSIST, '--yes', '--file', sqlFile])
  // Ids, markers and roles only: what `run` needs. No password or hash.
  writeFileSync(
    DATASET_FILE,
    JSON.stringify({ stage: plan.name, manifest: dataset.manifest, households: dataset.households }, null, 2),
  )
  log(`seeded for stage "${plan.name}" (scale ${scale}). Start the server (npm run dev), then: npm run load:test -- --stage ${plan.name}`)
}

function gitSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

async function serverBuild(origin) {
  try {
    const res = await fetch(`${origin}/api/version`, { signal: AbortSignal.timeout(5000) })
    const body = await res.json()
    return typeof body?.version === 'string' ? `${body.version} (${body.commit ?? 'unknown'})` : null
  } catch {
    return null
  }
}

async function run() {
  const plan = stagePlan()
  let origin
  try {
    origin = assertLocalPerfTarget(process.env.LOAD_BASE_URL ?? process.env.PERF_BASE_URL, process.env)
  } catch (error) {
    if (error instanceof PerfTargetRefusedError) fail(error.message.replace('perf:baseline', 'load test'))
    throw error
  }
  if (!existsSync(DATASET_FILE)) fail(`no seeded dataset; run npm run load:seed -- --stage ${plan.name} first`)
  const seeded = JSON.parse(readFileSync(DATASET_FILE, 'utf8'))
  const traffic = seeded.households.filter((h) => !h.sentinel)
  if (traffic.length < plan.trafficHouseholds) {
    fail(`seeded data has ${traffic.length} traffic households; stage "${plan.name}" needs ${plan.trafficHouseholds}`)
  }

  const { SCENARIOS } = await import(new URL('load-test/scenarios.ts', lib).href)
  const secret = process.env.JWT_SECRET || LOCAL_JWT_SECRET
  const picks = pickSessions(seeded.households, plan, SEED)
  const sessions = picks.map(({ label, household, account }) => {
    const token = jwt.sign({ userId: account.id, email: account.email, tv: 0, sid: crypto.randomUUID() }, secret, {
      algorithm: 'HS256',
      expiresIn: '2h',
    })
    return { label, household, account, cookie: `session_token=${token}` }
  })

  const build = await serverBuild(origin)
  if (build === null) log('warning: GET /api/version did not answer; is the server running?')
  log(`stage ${plan.name}: ${sessions.length} sessions, ${plan.trafficHouseholds} households, warmup ${plan.warmupMs / 1000}s, measured ${plan.measuredMs / 1000}s`)

  const controller = new AbortController()
  process.on('SIGINT', () => controller.abort())
  const result = await runStage({
    plan,
    sessions,
    allHouseholds: seeded.households,
    scenarios: SCENARIOS,
    seed: SEED,
    origin,
    fetch: globalThis.fetch,
    now: () => Date.now(),
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
      }),
    signal: controller.signal,
    onProgress: (line) => log(line),
  })
  const report = { ...result, source: gitSha(), serverBuild: build, dataset: seeded.manifest }

  mkdirSync(OUT, { recursive: true })
  const stamp = report.startedAt.replace(/[:.]/g, '-')
  const base = path.join(OUT, `${plan.name}-${stamp}`)
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2))
  writeFileSync(`${base}.md`, formatReport(report))
  console.log(formatReport(report))
  log(`report: ${path.relative(ROOT, base)}.md (and .json)`)
  process.exit(report.stopReason === 'completed' ? 0 : 1)
}

const command = process.argv[2]
if (command === 'seed') await seed()
else if (command === 'run') await run()
else {
  usage()
  process.exit(command === '--help' || command === '-h' ? 0 : 2)
}
