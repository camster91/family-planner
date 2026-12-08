# Prompt: finish all remaining code work on Herewoven

You are working on camster91/family-planner ("Herewoven"): Next.js 16 on Cloudflare Workers, with D1 + R2 in production. PostgreSQL is still used by some CI tests and is being retired. Read `AGENTS.md`, `docs/START_HERE.md` and `docs/CURRENT_STATE.md` first. Use the `gh` CLI for GitHub.

Finish every remaining code item below. Use parallel subagents in separate git worktrees where pieces are independent. Collect their commits on one branch and open one PR, so CI runs once and the owner merges once. Each piece keeps its own commits; merge with "Rebase and merge".

## Rules (do not break these)
- **Deploying:** never deploy. Never change secrets or Cloudflare settings. Never run wrangler with `--remote`.
- **Merging:** you may merge your own PRs once CI is green and no review threads are unresolved. Merge with "Rebase and merge".
- **Commits:**
  - commit as the same author identity as the existing commits (see `git log`)
  - end every commit message with a blank line, then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  - end every PR body with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
- **Never commit:** `.claude/`, `node_modules` junctions, or generated screenshots.
- **Never use a real Apple ID** or any real credentials.
- **Shared git config:** never run the husky CLI (`npx husky …`). It once rewrote the shared `core.hooksPath` and broke `git commit` in every worktree.
- **CI:** don't poll it in a loop. One background `until` loop that exits when checks finish is fine.
- **Review comments:** GitHub blocks merges while review threads are unresolved. Fix real Codex findings, reply, then resolve the thread (GraphQL `resolveReviewThread`).
- **Secret scanning:** gitleaks and GitGuardian flag fake passwords, keys and high-entropy test strings. Build such values at runtime (`["a","b"].join("-")`). Never add ignore files or rewrite history.

## Windows and worktree gotchas
- **Installing packages:** don't run `npm ci` in a worktree. Link the main checkout's packages instead, from PowerShell inside the worktree: `New-Item -ItemType Junction -Path node_modules -Target "<main checkout>\node_modules"`.
- **Jest finds no tests** in a worktree under `.claude`. Use `--testMatch '**/src/**/__tests__/**/*.test.ts' '**/src/**/__tests__/**/*.test.tsx'`.
- **workerd** fails on paths longer than 260 characters. Set `HEREWOVEN_LOCAL_D1_STATE` to a short `%TEMP%` path.
- **Line endings:** CRLF comes from autocrlf. `npm run format:check` fails locally on CRLF only. CI's format check covers only `e2e/**` and named workflow files; check those with `tr -d '\r' < file | npx prettier --check --stdin-filepath file`.
- **Known Windows-only failures:**
  - i18n "every literal t() key" test
  - message-mutations / attachments (POSIX paths)
  - settings-e2e-guard (bash)
  - recurring-dates-utc
- **Flaky tests:** `assistant-host.test.tsx` is flaky; re-run with `gh run rerun <id> --failed`.
- **Prettier:** don't run `prettier --write` on whole existing `src` files; it reformats unrelated lines.
- **Big tasks:** typecheck needs memory. After #683 merges, `npm run typecheck` runs five configs, each under 3 GB. Run long commands in the background.

## State when this prompt was written (2026-12-08)
- **On `main`:** #674–#682 are merged. That includes simple mode, iCloud sync (switched off), offline chore ticking, the VPS removal, `npm run dev:d1`, and the one-page `CURRENT_STATE.md`.
- **Open PR #683, branch `phase4/all`:** 35 commits, not yet merged. Contents:
  - React 19, eslint-config-next 16, @types/node 22, husky 9 (prepare script skips worktrees and agent shells), Prisma pinned to 7.10.1
  - typecheck split into five configs
  - CaptureBox, ChoresContent, InventoryClient and AssistantPanel split into smaller files
  - calendar sync health: parent notice and banner, plus `GET /api/ops/calendar-sync-health`
  - D1 migration `0027_calendar_sync_health.sql`
  - privacy page matched to the code: 90-day page-visit prune, Mailgun tracking forced off, rate-limit row clean-up
  - Play Store prep: `npm run play:screenshots`, `docs/product/PLAY_STORE_LISTING.md`
  - daily cron trigger in `wrangler.jsonc` (09:00 UTC → `/api/cron/recurring-chores` via `src/cloudflare/scheduled-jobs.ts`)
  - 62 of 92 Postgres Jest integration suites moved to a D1 harness (`src/__tests__/helpers/d1-harness.ts`, `*.d1.test.ts`)
  - CI cuts:
    - one desktop E2E shard per PR; all six shards and the QA jobs only via manual `full_suite`
    - Android only on Android or package changes
    - Jest on 4 workers
    - the duplicate Next build removed
  - The last push fixed two failures: React 19 dev build in the local smoke Workers, and a gitleaks hit in a test key. Build & Test's later steps (typecheck, lint, parallel Jest, Postgres steps) had not yet run in CI on the new code.
- **Branch `phase4/d1-default-e2e`:** in progress, partly WIP commits.
  - Done: `npm run dev` defaults to D1.
  - Not finished: moving E2E onto D1, i.e. replacing `pg`/`withDb` SQL in about 41 specs with a local-D1 helper and removing Postgres services from `e2e.yml`.
  - Its `e2e.yml` must keep #683's single-shard/`full_suite` changes.

## Work to finish, in order
1. **Get #683 green and merged.**
   - Run `gh pr checks 683`. Fix real failures.
   - Likely candidates: tests that aren't safe to run in parallel now that Jest uses 4 workers (move a failing suite to a serial step rather than going back to `--runInBand` for everything), and React 19 issues.
   - Resolve any review threads, then merge with "Rebase and merge".
2. **Finish E2E on D1** (`phase4/d1-default-e2e`).
   - Rebase onto `main`.
   - Finish porting the specs to a shared helper that runs SQL against the E2E server's local D1. Translate Postgres SQL to SQLite.
   - Seed from the fixture dataset and drop the Postgres services from `e2e.yml`. Specs that truly need Postgres (row locks or races) stay on one small Postgres job; list them.
   - Verify with the desktop shard, plus one manual `full_suite` run before merge.
   - If screenshot baselines change: run `gh workflow run e2e.yml --ref <branch> -f update_snapshots=true`, download into an empty folder, and copy only PNGs that differ from `main`.
3. **Finish the Jest port.**
   - Port the 7 unported Postgres suites to D1: food-planning persist and server, assistant-confirmation, account-deletion (check `scripts/cloudflare/fixtures/account-deletion.ts` first), profile-chore, routine-stack, routine-schedule-runtime.
   - Factor the copied "run just before the next write batch" wrapper (in locations, send-to-calendar and join-vs-deletion) into the harness.
   - Update the roughly 15 docs that still name deleted `*.integration.test.ts` files.
4. **Retire PostgreSQL, step 4** (`docs/plans/retire-postgres-dev-ci.md`).
   - Remove the Postgres branches of `storageBackend()` from app code, one area per commit: about 253 files import `@/lib/prisma`, and 263 branch on the backend.
   - Fix the 9 API routes that use Prisma with no D1 path: device and pairing routes, `board-version`, `lists/items/delete`.
   - Port or delete the 86 unit tests that mock `@/lib/prisma`.
   - Delete the Postgres-only suites that test removed code.
5. **Retire PostgreSQL, step 5:**
   - Remove `scripts/migrate.js`, the Postgres SQL migrations, the Postgres CI services and `docker-compose.yml`.
   - Keep `prisma/schema.prisma` only as the type source for D1, if the D1 read client still needs it.
   - Remove `pg` and `@prisma/adapter-pg` from dependencies.
   - Update `SETUP.md`, `README.md`, `AGENTS.md`, `CURRENT_STATE.md` and `CI_AND_RELEASE.md`.
6. **React Compiler lint rules.** #683 switched off 645 findings from eslint-plugin-react-hooks 7 (refs 449, set-state-in-effect 169, purity 11, globals 10, immutability 4, static-components 2). Re-enable them one area at a time with fixes, without changing behaviour.
7. **D1 vs Postgres differences** (step 4 settles these). Make D1 match the Postgres behaviour:
   - A keyed project or project-task create replays 201 after the row was deleted; it should return 404.
   - The D1 `Family.features` default lacks the `assistant` key. This needs a new D1 migration; flag it for applying before deploy.
   - Some D1 inventory errors are plain strings instead of coded bodies.
   - D1 food-source insert triggers accept a caller-supplied old `food_generation`.
8. **Docs:**
   - Update `docs/CURRENT_STATE.md`. Add rows for the new PRs to `docs/LAUNCH_CHECKLIST.md` only where there is a new owner step.
   - Remove the remaining Coolify scheduled-task mentions (API_CONTRACTS and others).

## Owner-only items (don't attempt; list them in the final report)
- **Launch:**
  - Mailgun and DNS (SPF, DKIM, DMARC)
  - D1/R2 backups with a tested restore
  - The support email in `src/lib/support.ts`
  - Required status checks on `main`
  - The production CSRF 403 check
  - The `SHARED_DEVICE_ENABLED` decision
  - The production smoke test
- **Before deploying #683:** apply D1 migrations `0026`/`0027` (and any new ones) to production D1. Set the `CRON_SECRET` Worker secret.
- **Real-world tests:** iCloud with a real Apple ID; fridge readability from 3 m; watching a parent go through first-run setup.
- **Google Play:** target age groups (Families policy), category, Spanish variant(s), listing support email, feature graphic, signing key, Play Console, publishing.
- **Other decisions:** a monitoring service, iOS, beta recruitment.

## Done means
- Every item in "Work to finish" is merged to `main` with CI green.
- CI no longer starts a Postgres service, except a deliberately kept, listed set of race tests (or none).
- The final report lists:
  - each PR and what it changed
  - any migrations to apply before deploy
  - anything left undone, and why
  - the owner-only list above
