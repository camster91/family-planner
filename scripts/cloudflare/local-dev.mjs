#!/usr/bin/env node
/**
 * Local development on D1 + R2, the same storage the production Worker uses.
 *
 *   npm run dev:d1          # migrate + seed (first run) + start the app
 *   npm run dev:d1:reset    # wipe local D1/R2 state, migrate and reseed
 *   npm run dev:d1:setup    # migrate + seed only (no server)
 *   npm run dev:d1:smoke    # setup, start, check a few pages, stop (CI)
 *   local-dev.mjs compute   # only the password-compute Worker (E2E server, e2e/support/serve.mjs)
 *
 * `--no-vars` leaves the production `vars` out of the generated config (only
 * NEXT_PUBLIC_APP_URL), so E2E feature switches come from its own env.
 *
 * Everything is local: Wrangler always runs with `--local`, the generated
 * config has no account id and uses a fabricated database id, and state lives
 * under `.wrangler/local-dev/` (gitignored). Nothing here can reach a remote
 * Cloudflare resource. See SETUP.md ("Local D1") for how this differs from the
 * Postgres path.
 *
 * The demo household is the deterministic #154 fixture dataset
 * (src/lib/fixtures/dataset.ts, also used by the Postgres seed and E2E),
 * anchored to today so the Today screen has current events and chores.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import bcrypt from 'bcryptjs'

// npm runs scripts from the package root. Prefer that path over the module's
// real path so a short alias (subst/junction, see SETUP.md) keeps Windows
// child-process paths under MAX_PATH.
const ROOT = existsSync(path.join(process.cwd(), 'database/cloudflare'))
  ? process.cwd()
  : fileURLToPath(new URL('../../', import.meta.url))
const WRANGLER = path.join(ROOT, 'node_modules/wrangler/bin/wrangler.js')
const NEXT = path.join(ROOT, 'node_modules/next/dist/bin/next')
// Override with HEREWOVEN_LOCAL_D1_STATE when the checkout path is long:
// workerd on Windows cannot open its SQLite files past MAX_PATH.
const STATE_ROOT = path.resolve(ROOT, process.env.HEREWOVEN_LOCAL_D1_STATE || '.wrangler/local-dev')
const PERSIST = path.join(STATE_ROOT, 'state')
const CONFIG = path.join(STATE_ROOT, 'wrangler.local-dev.json')
const SEEDED = path.join(STATE_ROOT, 'seeded.json')
// Fabricated: never a real D1 id. Local state is keyed by it.
const LOCAL_DATABASE_ID = '00000000-0000-0000-0000-00000000d1de'
// Fabricated local-only signing secret; an existing JWT_SECRET wins.
const LOCAL_JWT_SECRET = 'fabricated-local-d1-dev-jwt-secret-not-production-0123456789'
const PASSWORD_COMPUTE_SERVICE = 'herewoven-password-compute'

// Seed order follows src/lib/fixtures/seed.ts so foreign keys resolve.
const FIXTURE_TABLES = [
  ['families', 'Family'], ['users', 'User'], ['events', 'Event'], ['chores', 'Chore'],
  ['rewards', 'Reward'], ['lists', 'List'], ['listItems', 'ListItem'], ['recipes', 'Recipe'],
  ['ingredients', 'Ingredient'], ['recipeIngredients', 'RecipeIngredient'],
  ['familyMeals', 'FamilyMeal'], ['mealPlans', 'MealPlan'], ['mealPlanEntries', 'MealPlanEntry'],
  ['shoppingLists', 'ShoppingList'], ['shoppingItems', 'ShoppingItem'],
]

const wranglerEnv = {
  ...process.env,
  WRANGLER_SEND_METRICS: 'false',
  WRANGLER_CI_DISABLE_CONFIG_WATCHING: 'true',
}

function usage() {
  console.log('Usage: node scripts/cloudflare/local-dev.mjs <start|setup|reset|smoke|compute> [--port 3000] [--reseed] [--anchor <ISO date>] [--no-vars]')
}

function argument(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? null : (process.argv[index + 1] ?? null)
}

function log(message) {
  console.log(`[dev:d1] ${message}`)
}

function wrangler(args) {
  return execFileSync(process.execPath, [WRANGLER, ...args], {
    cwd: ROOT, env: wranglerEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 180_000,
  })
}

/** wrangler.jsonc may contain comments/trailing commas; strip them outside strings. */
function parseJsonc(text) {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

function writeLocalConfig(port) {
  const production = parseJsonc(readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8'))
  const vars = { ...(process.argv.includes('--no-vars') ? {} : production.vars), NEXT_PUBLIC_APP_URL: `http://localhost:${port}` }
  // Only the bindings the app reads through getCloudflareContext in `next dev`.
  // No account_id, no production ids, no Worker entrypoint.
  const config = {
    name: 'herewoven-local-dev',
    compatibility_date: production.compatibility_date,
    compatibility_flags: production.compatibility_flags,
    vars,
    services: [{ binding: 'PASSWORD_COMPUTE', service: PASSWORD_COMPUTE_SERVICE }],
    d1_databases: [{
      binding: 'DB', database_name: 'herewoven-local-dev', database_id: LOCAL_DATABASE_ID,
      migrations_dir: path.join(ROOT, 'database/cloudflare'),
    }],
    r2_buckets: [{ binding: 'UPLOADS', bucket_name: 'herewoven-local-dev-uploads' }],
  }
  mkdirSync(STATE_ROOT, { recursive: true })
  writeFileSync(CONFIG, JSON.stringify(config, null, 2))
  return vars
}

const dbArgs = () => ['DB', '--local', '--config', CONFIG, '--persist-to', PERSIST]

function d1Query(sql) {
  const output = wrangler(['d1', 'execute', ...dbArgs(), '--json', '--command', sql])
  return JSON.parse(output)[0].results
}

function migrate() {
  log('applying D1 migrations (local)')
  const output = wrangler(['d1', 'migrations', 'apply', ...dbArgs()])
  const applied = new Set(output.match(/\d{4}_[\w-]+\.sql/g) ?? []).size
  log(applied ? `applied ${applied} migration(s)` : 'migrations already up to date')
}

function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL'
  if (value instanceof Date) return String(value.getTime())
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return `'${text.replaceAll("'", "''")}'`
}

function todayAnchor() {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12))
}

async function seed(anchorArg) {
  const lib = pathToFileURL(path.join(ROOT, 'src/lib/fixtures/')).href
  const { buildFixtureDataset, resolveFixtureAnchor, FIXTURE_PASSWORD } = await import(`${lib}dataset.ts`)
  const anchor = anchorArg ? resolveFixtureAnchor(anchorArg) : todayAnchor()
  const dataset = buildFixtureDataset(anchor)

  const columns = new Map()
  for (const row of d1Query("SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table'")) {
    if (!columns.has(row.t)) columns.set(row.t, new Set())
    columns.get(row.t).add(row.c)
  }

  const passwordHash = await bcrypt.hash(FIXTURE_PASSWORD, 12)
  const statements = []
  const counts = {}
  for (const [key, table] of FIXTURE_TABLES) {
    const known = columns.get(table)
    if (!known) throw new Error(`D1 schema has no ${table} table; the fixture dataset and D1 migrations have drifted`)
    for (const source of dataset[key]) {
      const row = table === 'User' ? { ...source, password: passwordHash } : source
      const names = Object.keys(row).filter((name) => row[name] !== undefined)
      const unknown = names.filter((name) => !known.has(name))
      if (unknown.length) throw new Error(`D1 ${table} has no column(s) ${unknown.join(', ')}; update the D1 seed mapping`)
      const updates = names.filter((name) => name !== 'id').map((name) => `"${name}" = excluded."${name}"`)
      statements.push(
        `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map((n) => sqlValue(row[n])).join(', ')})` +
          ` ON CONFLICT ("id") DO UPDATE SET ${updates.join(', ')};`,
      )
    }
    counts[table] = dataset[key].length
  }
  const file = path.join(STATE_ROOT, 'seed.sql')
  writeFileSync(file, statements.join('\n') + '\n')
  log(`seeding demo households (anchor ${dataset.anchor})`)
  wrangler(['d1', 'execute', ...dbArgs(), '--file', file])
  writeFileSync(SEEDED, JSON.stringify({ anchor: dataset.anchor, counts }, null, 2))
  log(`seeded: ${Object.entries(counts).map(([t, n]) => `${t} ${n}`).join(', ')}`)
}

async function setup({ port, reseed, anchor }) {
  writeLocalConfig(port)
  migrate()
  if (reseed || !existsSync(SEEDED)) await seed(anchor)
  else log('demo data already seeded (use --reseed or dev:d1:reset to refresh)')
}

function generateClients() {
  // Same generation `npm run dev` performs; the D1 read client is required.
  log('generating Prisma clients')
  const prisma = path.join(ROOT, 'node_modules/prisma/build/index.js')
  const opts = { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] }
  execFileSync(process.execPath, [prisma, 'generate'], opts)
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/cloudflare/generate-read-schema.mjs')], opts)
  execFileSync(process.execPath, [prisma, 'generate', '--config', 'prisma/cloudflare-read.config.ts'], opts)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitFor(url, child, timeoutMs, accept = (status) => status < 500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`process exited (${child.exitCode}) before ${url} was ready`)
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60_000) })
      if (accept(response.status)) return response
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`timed out waiting for ${url}`)
}

function stop(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  } else {
    try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
  }
}

async function startCompute({ quiet, detached = process.platform !== 'win32' }) {
  const stdio = quiet ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit']
  // The private password-compute Worker (bcrypt) runs as its own local
  // `wrangler dev`; the app reaches it through the dev registry by name.
  const computePort = await freePort()
  const inspectorPort = await freePort()
  log(`starting local password-compute Worker on 127.0.0.1:${computePort}`)
  const compute = spawn(process.execPath, [
    WRANGLER, 'dev', '--local', '--config', path.join(ROOT, 'wrangler.password-compute.jsonc'),
    '--persist-to', PERSIST, '--ip', '127.0.0.1', '--port', String(computePort),
    '--inspector-port', String(inspectorPort), '--show-interactive-dev-session=false',
  ], { cwd: ROOT, env: wranglerEnv, stdio, detached })
  const computeLog = []
  if (quiet) for (const s of [compute.stdout, compute.stderr]) s.on('data', (d) => computeLog.push(String(d)))
  try {
    // 404 is the worker's answer to anything but its private POST path.
    await waitFor(`http://127.0.0.1:${computePort}/`, compute, 120_000, (status) => status === 404)
  } catch (error) {
    if (quiet) console.error(computeLog.join(''))
    stop(compute)
    throw error
  }
  return { compute, computeLog }
}

async function startServers({ port, vars, quiet }) {
  const stdio = quiet ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit']
  const detached = process.platform !== 'win32'
  const { compute, computeLog } = await startCompute({ quiet })

  log(`starting next dev on http://localhost:${port} (HEREWOVEN_STORAGE=d1)`)
  const appEnv = {
    ...process.env,
    ...vars,
    HEREWOVEN_STORAGE: 'd1',
    JWT_SECRET: process.env.JWT_SECRET || LOCAL_JWT_SECRET,
    // Read by next.config.js to bind local D1/R2 through Wrangler.
    HEREWOVEN_LOCAL_D1_CONFIG: CONFIG,
    HEREWOVEN_LOCAL_D1_PERSIST: path.join(PERSIST, 'v3'),
    WRANGLER_SEND_METRICS: 'false',
    PORT: String(port),
  }
  // D1 mode never needs Postgres; an inherited URL must not be used by mistake.
  delete appEnv.DATABASE_URL
  const app = spawn(process.execPath, [NEXT, 'dev', '--port', String(port)], { cwd: ROOT, env: appEnv, stdio, detached })
  const appLog = []
  if (quiet) for (const s of [app.stdout, app.stderr]) s.on('data', (d) => appLog.push(String(d)))
  return { compute, app, appLog, computeLog }
}

async function smoke(port, servers) {
  const base = `http://127.0.0.1:${port}`
  const health = await waitFor(`${base}/api/health`, servers.app, 300_000, () => true)
  log(`GET /api/health -> ${health.status}`)
  const login = await waitFor(`${base}/login`, servers.app, 300_000, () => true)
  if (login.status !== 200) throw new Error(`GET /login -> ${login.status}`)
  log('GET /login -> 200')

  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email: 'parent.a@example.test', password: 'Fixture-Only-Passw0rd!' }),
  })
  const body = await response.text()
  if (response.status !== 200) throw new Error(`POST /api/auth/login -> ${response.status}: ${body.slice(0, 300)}`)
  const cookie = (response.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ')
  log('POST /api/auth/login (fixture parent, D1 + password compute) -> 200')

  const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } })
  const meBody = await me.json().catch(() => ({}))
  const name = meBody?.user?.name ?? meBody?.name
  if (me.status !== 200) throw new Error(`GET /api/auth/me -> ${me.status}`)
  log(`GET /api/auth/me -> 200 (${name ?? 'signed in'})`)

  const dashboard = await fetch(`${base}/dashboard`, { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(300_000) })
  if (dashboard.status !== 200) throw new Error(`GET /dashboard -> ${dashboard.status}`)
  log('GET /dashboard (signed in) -> 200')
}

const command = process.argv[2]
if (!['start', 'setup', 'reset', 'smoke', 'compute'].includes(command)) {
  usage()
  process.exit(command === '--help' || command === '-h' ? 0 : 2)
}

const port = Number(argument('--port') ?? process.env.PORT ?? (command === 'smoke' ? 0 : 3000)) || (await freePort())
const anchor = argument('--anchor')
let reseed = process.argv.includes('--reseed')

if (command === 'reset' || command === 'smoke') {
  log(`removing ${path.relative(ROOT, STATE_ROOT)}`)
  rmSync(STATE_ROOT, { recursive: true, force: true })
  reseed = true
}

if (command === 'compute') {
  // Uses the config and state an earlier setup/reset wrote; runs until killed.
  if (!existsSync(CONFIG)) {
    console.error(`[dev:d1] no local config at ${CONFIG}; run setup or reset first`)
    process.exit(1)
  }
  // Not detached: the Worker stays in the caller's process group, so a
  // supervisor that kills the group (Playwright's webServer) also stops it
  // and the inherited stdout/stderr pipes close.
  const { compute } = await startCompute({ quiet: false, detached: false })
  log('password-compute Worker ready')
  const end = (code) => { stop(compute); process.exit(code) }
  process.on('SIGINT', () => end(0))
  process.on('SIGTERM', () => end(0))
  compute.on('exit', (code) => process.exit(code ?? 1))
} else {
  try {
    await setup({ port, reseed, anchor })
  } catch (error) {
    console.error(`[dev:d1] setup failed: ${error.stderr || error.message}`)
    process.exit(1)
  }
  if (command === 'setup' || command === 'reset') {
    log('done. Start the app with: npm run dev:d1')
    process.exit(0)
  }

  generateClients()
  const vars = writeLocalConfig(port)
  const servers = await startServers({ port, vars, quiet: command === 'smoke' })
  const shutdown = (code) => {
    stop(servers.app)
    stop(servers.compute)
    process.exit(code)
  }
  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))

  if (command === 'smoke') {
    try {
      await smoke(port, servers)
      log('smoke passed')
      shutdown(0)
    } catch (error) {
      console.error(`[dev:d1] smoke failed: ${error.message}`)
      console.error(servers.appLog.join('').slice(-8000))
      shutdown(1)
    }
  } else {
    log('demo sign-in: parent.a@example.test / Fixture-Only-Passw0rd! (fake, local only)')
    servers.app.on('exit', (code) => shutdown(code ?? 0))
    servers.compute.on('exit', (code) => {
      console.error(`[dev:d1] password-compute Worker exited (${code})`)
      shutdown(1)
    })
  }
}
