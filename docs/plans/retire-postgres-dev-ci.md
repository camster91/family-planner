# Retiring Postgres from local development and CI

2026-12-07 plan. Production already runs on D1 + private R2
(`docs/architecture/CLOUDFLARE_RUNTIME.md`). Local development and most CI
still run on PostgreSQL. This plan lists what still needs Postgres, the order
to move it, and the risks. It changes nothing by itself: Postgres stays until
each step below lands in its own PR.

Step 0 is done in the same PR as this plan: `npm run dev:d1` runs the app
locally on D1 + R2 with the fixture households (`SETUP.md`, "Local D1").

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

1. **Local dev default (this PR, then a docs flip).** `dev:d1` exists. Once a
   few people have used it, make `SETUP.md` lead with it and move the Postgres
   path to an appendix. No code removal.
2. **E2E on D1.** Add one E2E shard that runs against `dev:d1`-style local
   state (or the built Worker via `scripts/cloudflare/local-runtime.mjs`).
   Replace `withDb` helpers with a small shared D1 helper (`wrangler d1 execute
   --local`, or an authenticated test-only route that is compiled out of
   production). Move specs in batches; the 41 DB-touching specs are the work.
   Then switch the remaining shards and drop the 6 Postgres services in
   `e2e.yml`.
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
- **CI time.** `next dev` cold compiles are slow; D1 E2E shards should use a
  built Worker, not `next dev`, to stay inside the current job budgets.
- **Windows.** Wrangler/Miniflare on Windows is slower to start than on Linux;
  keep every script `node`-only (no shell features) as `local-dev.mjs` does.
