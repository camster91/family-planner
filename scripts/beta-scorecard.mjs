#!/usr/bin/env node
// Beta scorecard (#287, PR101 D-6).
//
//   npm run beta:scorecard                      # local dev D1 (npm run dev), as of today (UTC)
//   npm run beta:scorecard -- --json            # the same as JSON
//   npm run beta:scorecard -- --as-of 2026-11-02
//   BETA_SCORECARD_ALLOW_REMOTE=1 npm run beta:scorecard -- --remote   # production D1
//
// Reads the BetaMetricDaily counts and prints each beta criterion of
// docs/PRODUCT_PROGRAM.md with its measured value and PASS / FAIL /
// INSUFFICIENT DATA. Households appear as numbers only (numbered inside the
// database; no id or name is read). Read-only: two SELECT statements through
// `wrangler d1 execute`.
//
// The local dev D1 by default. Reading production (--remote) needs
// BETA_SCORECARD_ALLOW_REMOTE=1 and Cameron's approval (AGENTS.md); recruiting
// beta households does too.
//
// Needs Node >= 22.18 (TypeScript modules loaded via built-in type stripping).

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const sc = await import(new URL('../src/lib/beta-scorecard.ts', import.meta.url).href)

const USAGE = 'Usage: npm run beta:scorecard -- [--json] [--as-of YYYY-MM-DD] [--remote]'

const argv = process.argv.slice(2)
let json = false
let remote = false
let asOf = new Date().toISOString().slice(0, 10)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--json') json = true
  else if (arg === '--remote') remote = true
  else if (arg === '--as-of' && /^\d{4}-\d{2}-\d{2}$/.test(argv[i + 1] ?? '')) asOf = argv[++i]
  else if (arg === '--help' || arg === '-h') {
    console.log(USAGE)
    process.exit(0)
  } else {
    console.error(USAGE)
    process.exit(2)
  }
}

const verdict = sc.evaluateScorecardTarget(remote, process.env)
if (!verdict.allowed) {
  console.error(`Refusing to read this database:\n  - ${verdict.reasons.join('\n  - ')}`)
  process.exit(1)
}

// Same state and config as `npm run dev` (scripts/cloudflare/local-dev.mjs).
const stateRoot = path.resolve(root, process.env.HEREWOVEN_LOCAL_D1_STATE || '.wrangler/local-dev')
const target = remote
  ? ['DB', '--remote', '--config', path.join(root, 'wrangler.jsonc')]
  : ['DB', '--local', '--config', path.join(stateRoot, 'wrangler.local-dev.json'), '--persist-to', path.join(stateRoot, 'state')]
if (!json) console.log(`beta:scorecard -> ${remote ? 'production D1 (--remote, allowed by env)' : 'local dev D1'}`)

function query(sql) {
  const out = execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', ...target, '--json', '--command', sql],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const [result] = JSON.parse(out)
  if (!result?.success) throw new Error('D1 query failed')
  return result.results
}

try {
  const rows = query(sc.scorecardRowsSql(sc.windowStartDay(asOf)))
  const optedIn = query(sc.SCORECARD_OPTED_IN_SQL)[0]?.n ?? 0
  const card = sc.computeScorecard({ rows, householdsOptedIn: optedIn }, asOf)
  console.log(json ? JSON.stringify(card, null, 2) : sc.formatScorecard(card))
} catch (err) {
  console.error('beta:scorecard failed:', err instanceof Error ? err.message : String(err))
  process.exitCode = 1
}
