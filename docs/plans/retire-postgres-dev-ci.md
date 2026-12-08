# Retiring Postgres from local development and CI

2026-12-07 plan. Production already runs on D1 + private R2
(`docs/architecture/CLOUDFLARE_RUNTIME.md`). Local development and most CI
still run on PostgreSQL. This plan lists what still needs Postgres, the order
to move it, and the risks. It changes nothing by itself: Postgres stays until
each step below lands in its own PR.

Step 0 is done in the same PR as this plan: `npm run dev:d1` runs the app
locally on D1 + R2 with the fixture households (`SETUP.md`, "Local D1").

Status (2026-12-08): steps 1 and 2 are done. `npm run dev` is the D1 path and
`SETUP.md` leads with it; the Postgres dev server is `npm run dev:pg` and its
setup is the SETUP.md appendix. Both stay until step 5. The Playwright suite
runs on local D1 + R2 in every `e2e.yml` job; no E2E job has a Postgres
service.

Status (2026-12-08): steps 3, 4 and 5 are done on branch `phase5/all`.
Jest runs unit suites plus `*.d1.test.ts` suites on the in-memory D1 harness;
every `*.integration.test.ts`, `RUN_DB_INTEGRATION`, `storageBackend()`,
`src/lib/prisma.ts`, `scripts/migrate.js`, the Postgres `database/*.sql`,
`docker-compose.yml`, `dev:pg`, `fixtures:seed`/`fixtures:reset`,
`backfill:meals-groceries`, the two rehearse scripts and the `pg`,
`@types/pg` and `@prisma/adapter-pg` packages are removed. `release.yml` and
`e2e.yml` have no Postgres. `prisma/schema.prisma` stays only as the type
source for the generated D1 read client. Remaining follow-up: delete the
unreachable Prisma-typed helper code still in about 14 library files
(household-lock, event-preparation runtime/storage/state-store, ai/meter,
ai/household-setting, recurringChores, routine-schedule-expansion,
routine-occurrence-policy, chore-complete, assistant-source-proof authorize,
calendar-planning/schedule-source, ai-usage-server). The text below is the
plan as written; the step 3 tables and "D1/Postgres differences" are
history (those differences are now fixed, see `docs/CURRENT_STATE.md`).

## Inventory (counted on `main` at f5e6157a)

Counts come from `grep`/`find` over the tree; re-run them before each step.

| Area | What still needs Postgres | Count |
| --- | --- | --- |
| Jest DB integration tests | `*.integration.test.ts` files gated by `RUN_DB_INTEGRATION=1` against a real Postgres | 92 files (70 listed in the release.yml "database-backed routes" step; the rest in the fixture, import and isolated catalog/backfill steps) |
| Jest unit tests | Mock `@/lib/prisma` (`jest.mock('@/lib/prisma'…)`); no database, but they exercise the Prisma branch | 86 files |
| E2E direct SQL | Specs that open their own `pg` client (`withDb` helpers) to arrange or assert rows | 41 of 122 specs; 47 e2e files import `pg`; 36 local `withDb` definitions; 187 `withDb(` call sites |
| E2E setup | `e2e/global-setup.ts` requires `DATABASE_URL` and runs `fixtures:seed` | 1 |
| App source | Non-test files importing `@/lib/prisma` (the Postgres client) | 253 |
| App source | Non-test files branching on `storageBackend()` (D1 vs Postgres) | 263 |
| API routes | `route.ts` files that import `@/lib/prisma` but never call `storageBackend()` directly (may branch in a helper; each needs an audit) | 9 of 249 (`device/pair/claim`, `device/pair/status`, `device/session/refresh`, `device/today`, `device/today/version`, `family/board-version`, `family/devices/pairings`, `family/devices/pairings/[id]/confirm`, `lists/items/delete`) |
| Schema | `scripts/migrate.js` (1359 lines) + `prisma/schema.prisma` (90 models) are the Postgres schema; D1 has its own 26 reviewed SQL migrations in `database/cloudflare/` | 2 schemas |
| CI services | `image: postgres` service containers | 8 (6 in e2e.yml, 2 in release.yml) |
| Scripts | Files under `scripts/` and `.github/scripts/` that use `pg`, `@prisma/client`, `adapter-pg` or `DATABASE_URL` (fixtures, backfills, recovery rehearsal, checked-image smoke) | 13 |

What already runs on D1 without Postgres: the D1 schema/identity/read/household
smokes (`npm run cloudflare:test:*`, "D1 read smoke" job) and now `dev:d1`.

## Order

Each step is one PR, keeps Postgres jobs green until the replacement is proven,
and deletes the Postgres piece only after the D1 piece has passed on `main` for
a few days.

1. **Local dev default. Done.** `npm run dev` runs `dev:d1`; `npm run dev:pg`
   keeps the Postgres `next dev` until step 5. `SETUP.md`, `README.md`,
   `CONTRIBUTING.md`, `docs/START_HERE.md` and `setup.sh`/`setup.bat` lead with
   D1; the Postgres path is the SETUP.md appendix. No code removal.
2. **E2E on D1. Done.** `next start` (the production build) runs with
   `HEREWOVEN_STORAGE=d1`; `e2e/support/serve.mjs` resets, migrates and seeds
   local D1 on every server start, and `e2e/support/d1-bridge.cjs` binds local
   D1/R2/password-compute in the server process (Wrangler `getPlatformProxy`)
   with a loopback-only SQL route for specs. One helper,
   `e2e/support/db.ts`, replaced every `pg`/`withDb` helper and translates
   the specs' Postgres SQL to SQLite. All six Postgres services are gone from
   `e2e.yml`; no spec needed to stay on Postgres. Porting found five D1
   parity bugs in app code (inventory edit and not-found bodies, routine
   stack candidates, message replay header, device pairing actor, foreign
   project status), fixed in the same PR. `docs/testing/E2E.md` has the
   details.
3. **Jest integration tests on D1.** Port the 92 `*.integration.test.ts` files
   to run against a Miniflare D1 (the pattern in
   `scripts/cloudflare/read-smoke.mjs` and the `scripts/cloudflare/fixtures/`
   workers). Start with tests whose route already has a D1 branch; many
   already have a D1 twin in `scripts/cloudflare/fixtures/`, so retire the
   Postgres duplicate instead of porting it. Then drop the release.yml
   Postgres service and the migrate/schema-diff/fixture-idempotency steps.
4. **Remove the Postgres branch from app code.** Delete the `postgres` side
   of `storageBackend()` branches (263 files) and the 253 `@/lib/prisma`
   imports, route by route, starting with the 9 routes above. Keep Prisma
   *types* (the generated D1 read client) if they are still useful.
5. **Remove the Postgres schema and tooling.** `scripts/migrate.js`,
   `prisma/schema.prisma` as a Postgres schema (keep a SQLite projection only
   if step 4 still needs generated types), `pg`/`@prisma/adapter-pg`,
   the checked-image/container jobs and the 13 scripts. Archive the recovery
   rehearsal docs that only apply to Postgres.

## Risks

- **Lost coverage.** The 92 integration tests are the main proof of household
  isolation and write races on the Postgres path. Do not delete one until its
  D1 equivalent passes; track a per-file checklist in the step 3 PR.
- **Concurrency semantics differ.** Postgres tests cover row locks and
  `SELECT … FOR UPDATE` races (`membership-locks`, `membership-write-races`).
  D1 is single-writer with batches, not interactive transactions; the D1
  tests must assert the D1 guarantees (guards, epochs, batch atomicity), not
  copy the Postgres ones.
- **Schema drift.** Two schemas exist today. Until step 5, every schema change
  still needs both `scripts/migrate.js` and a `database/cloudflare/` migration.
  The `dev:d1` seed fails loudly if a fixture column is missing in D1, which
  catches some drift early.
- **Installed clients and recovery.** The Postgres recovery rehearsal and
  checked-image jobs back the historical VPS/Coolify recovery path. Removing
  them needs Cameron's decision that the path is fully retired (`AGENTS.md`
  approval boundaries); it is not an engineering-only call.
- **CI time.** `next dev` cold compiles are slow; the D1 E2E jobs use the
  production `next start` build, not `next dev`. A D1 page renders slower
  through the local bindings than a Postgres page did, so the bridge sends
  full-page HTML whole (`e2e/support/d1-bridge.cjs`).
- **Windows.** Wrangler/Miniflare on Windows is slower to start than on Linux;
  keep every script `node`-only (no shell features) as `local-dev.mjs` does.

## Step 3 progress (branch `phase4/jest-d1`, 2026-12-07)

The harness is `src/__tests__/helpers/d1-harness.ts`: the real
`database/cloudflare/*.sql` migrations on in-memory `node:sqlite` behind a
D1 binding adapter (batch = one transaction; D1's type refusals), installed
as `getCloudflareContext().env.DB` with `HEREWOVEN_STORAGE=d1`. Routes run
their production D1 branch with real signed sessions, and
`withD1ReadClient` runs the generated Prisma D1 read client. It replaces
the Miniflare idea above for Jest; the workerd smokes stay as they are.
D1 suites are named `*.d1.test.ts` and run in release.yml's "Test
database-backed routes and libraries on D1" step (no Postgres).

62 of the 92 Postgres suites are retired: 58 replaced by D1 suites, and
`event-participants`, `event-series`, `event-all-day` and
`person-chore-create` covered by their D1 twins in
`scripts/cloudflare/fixtures/`. Lock-held races are rewritten as D1
interleavings (the competing change commits just before the route's write
batch, and the guarded batch must refuse it).

Still on Postgres (30), and why:

| Suite | Why it stays |
| --- | --- |
| `membership-locks`, `membership-write-races` | Row-lock / `FOR UPDATE` semantics; D1 equivalents are guards and epochs, already in the ported route suites |
| `prisma-pool-lifecycle` | Postgres connection pool only |
| `routine-stack-migration-guards`, `member-audit-subject`, `backfill/*` (3), `fixtures`, `imports/persistence`, `imports/reconciliation`, `imports/meal-planner-canonical` | Postgres schema/migration, backfill, fixture-seed and import contracts (separate release.yml steps or Postgres-only import code) |
| `idempotency` | Tests the Postgres `withIdempotency` helper; the D1 coordinator has its own `idempotency.d1` suite |
| `beta-metrics`, `responsibility-storage` | D1 suites added; the Postgres ones keep the operator scorecard SQL and Postgres CHECK cases |
| `inventory`, `adjustments`, `inventory-change`, `list-cover-lifecycle`, `recipe-write`, `meal-prep`, `recurring-series`, `board-weather` | D1 suites added; the remaining cases drive Postgres-only library code (`adjustInventoryItem(prisma)`, cook-suggestion caps, the confirm step, `pruneUnreferencedUploads`, `mutateBatchedMeal`, `addRecipeToGroceries(prisma)`, `applyFrequencyEditInTx`, in-flight weather dedupe). Delete them with that code in step 4 |
| `food-planning/persist`, `food-planning/server` | Not ported yet; `scripts/cloudflare/fixtures/food-planning.ts` covers part |
| `assistant-confirmation` | Not ported yet; `fixtures/assistant-actions.ts` misses changed-source refusal, target-proof refusal, 401 replay after a token_version bump, foreign delete, profile-chore receipt |
| `account-deletion` | Not ported yet; compare with `fixtures/account-deletion.ts` (38 checks) first |
| `profile-chore`, `routine-stack`, `routine-schedule-runtime` | Not ported yet (1.4k–2.6k lines each) |

D1/Postgres differences the ports found and left as they are (decide
separately): a keyed project/project-task create replays its 201 after
the row is deleted (Postgres answers 404); D1's `Family.features` column
default has no `assistant` key (only raw inserts are affected); other D1
inventory errors are flat strings where Postgres returns coded bodies;
D1 food-source insert triggers accept a caller-supplied old
`food_generation` (no app writer supplies one).
