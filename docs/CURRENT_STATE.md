# Current state — 2026-12-08

One page. Update it when something here stops being true; put history in
`git log` and pull requests, not here. The dated log this file used to hold
(2026-09 to 2026-12) is in
[archive/CURRENT_STATE_LOG_TO_2026-12-07.md](archive/CURRENT_STATE_LOG_TO_2026-12-07.md).

## Runtime

- **Production route:** Cloudflare Workers + D1 + private R2, configured in
  `wrangler.jsonc` ([Cloudflare runtime](architecture/CLOUDFLARE_RUNTIME.md)).
  The VPS, Docker image and Coolify route were removed in #679.
- **Live deploy state** (deployed revision, domains, rollback) is recorded in
  rollout registry #604, not here. A merge to `main` deploys by
  itself (Cloudflare Workers Builds, since Nov 3), so apply new migrations first.
- **D1 schema:** 31 migrations in `database/cloudflare/` (latest
  `0031_platform_settings.sql`, which must be applied before the deploy that
  contains it: it names the owner and marks directory connections). Apply a migration to production
  D1 **before** deploying code that reads its columns. Before the next
  deploy, apply in order: `0026_board_view` and `0027_calendar_sync_health`
  (#683) if not applied yet, then `0028_family_features_assistant_default`
  (a raw `Family` insert with the old default features gets `assistant` =
  false) and `0029_food_generation_fresh_insert` (food tables refuse a
  reused or retired `food_generation` on insert).
- **D1 parity fixes (2026-12-08):** a keyed project / project-task create
  replay answers 404 once its row is gone; inventory errors use the coded
  `{ error: { code, message, retryable } }` body; assistant confirmations
  of reviewed deletions work (before, every reviewed delete was refused);
  the `meal_planned` beta metric is counted; another household's
  anniversary or reward claim answers 403; routine stack candidates
  read and fingerprint correctly; a saved routine reopens in the editor;
  moving a routine step to an account keeps its household member.
- **Daily cron:** a Cloudflare cron trigger in `wrangler.jsonc` (09:00 UTC)
  calls `/api/cron/recurring-chores` through the Worker's `scheduled`
  handler (`src/cloudflare/scheduled-jobs.ts`). Without the
  `CRON_SECRET` secret it uses a value derived from `JWT_SECRET`. It syncs stale calendar connections only when
  `CALENDAR_AUTO_SYNC_ENABLED` is exactly `1` (off; not in `wrangler.jsonc`).

## Local development and CI

- PostgreSQL is fully retired. Production, `npm run dev` (same as
  `npm run dev:d1`), Jest and E2E all run on D1 + R2. There is no
  `dev:pg`, `docker-compose.yml`, `scripts/migrate.js`, `fixtures:seed` or
  `DATABASE_URL`. `prisma/schema.prisma` stays only as the type source for
  the generated D1 read client. History:
  [plans/retire-postgres-dev-ci.md](plans/retire-postgres-dev-ci.md).
- `npm run dev` runs the app on local D1 + R2 with seeded fixture households
  (`scripts/cloudflare/local-dev.mjs`; see `SETUP.md`). Nothing touches
  remote Cloudflare. The E2E server seeds the same households into its own
  local D1 on every start (`e2e/support/serve.mjs`; `docs/testing/E2E.md`).
- Jest runs the unit suites plus the `*.d1.test.ts` suites on the in-memory
  D1 harness (`src/__tests__/helpers/d1-harness.ts`).
- `npm run beta:scorecard` reads the local dev D1 by default. It reads
  production only with `--remote` plus `BETA_SCORECARD_ALLOW_REMOTE=1`, and
  only with Cameron's approval.
- CI on every PR: `Build & Test` (a final job that passes only when the
  parallel secret scan, typecheck, lint/format/D1 smokes/audit, unit and D1
  Jest shard jobs all pass), D1 read smoke, Cloudflare build and bundle
  measurement, E2E (one shared build, then each viewport split across 4
  machines; `E2E (Playwright)` gates them), Android tests, GitGuardian.
  A PR's CI takes about 12 minutes (was about 30). No CI job
  runs Postgres. None of these are required checks yet (launch checklist
  row 8).
- Lint: the React Compiler rules `static-components`, `immutability`,
  `globals`, `purity`, `set-state-in-effect` and `refs` are on for every
  file with no findings. The per-file backlog lists are gone.

## Known gaps

- The calendar page no longer starts an opportunistic two-way calendar
  refresh. Connections sync with "Sync now" in Settings. A D1 daily refresh
  exists behind `CALENDAR_AUTO_SYNC_ENABLED` (off; owner decision in
  `product/CALENDAR_INTEROPERABILITY.md`).
- No non-test source uses `$queryRaw`, `$executeRaw`, `$transaction` or
  `Prisma.TransactionClient` any more. About 20 files still import
  `@prisma/client` *types* (select shapes) for the generated D1 read
  client. Every route test now runs on the in-memory D1 harness
  (`src/__tests__/helpers/d1-harness.ts`); the old fake Prisma test
  database is deleted.
- A local load-test runner exists (`npm run load:seed`, `npm run
  load:test`; `testing/LOAD_TEST.md`). It runs against the local D1 dev
  server only, with fabricated households, and reports client-side timings.
  There are no server/DB metrics or shared-device traffic yet. A first
  `beta` run on `next dev` stopped early: the Today page passed the 15 s
  request deadline under 10 sessions (not yet checked on a production build).
- The D1 read smoke and list smoke bundle React (lucide icons from
  `src/lib/features.ts`), so they build with `NODE_ENV=production`.

## Service keys

The owner pastes them in the app: **Settings → Herewoven owner**
(`/dashboard/settings/owner`), one key each for Mailgun, Claude, Google
Calendar and Outlook. Values are encrypted in D1 (`PlatformSetting`), checked
with the service before they are saved, and win over a Worker secret of the
same name (`src/lib/platform-settings.ts`). `JWT_SECRET` stays a Worker secret:
it is what encrypts them.

## Feature switches that are off in `wrangler.jsonc`

| Switch | What it holds back | To turn on |
|---|---|---|
| `FAMILY_CLAUDE_AI_READY` = `"0"` | Smart Add and Ask (Claude) | Save a Claude key on the owner's page |
| `SHARED_DEVICE_ENABLED` (unset) | Paired fridge tablets | Owner decision, then `"1"` |
| `CALENDAR_AUTO_SYNC_ENABLED` (unset) | Daily sync of connected calendars in the existing cron | Owner decision, then `"1"` |

Pull requests still open on 2026-12-07 add more: iCloud two-way calendar sync
(#680, off by default, needs a real Apple ID test), simple mode (#677) and
offline chore mark-done for kids (#681).

## What is left before families

The owner steps are in [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md), "Must do
before the first family signs up": email (Mailgun + DNS), a tested D1/R2
restore, the support address in `src/lib/support.ts`, required status checks,
the production CSRF check and a production smoke test. After those, a 3–5
family beta.
