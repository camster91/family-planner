# Current state — 2026-12-07

One page. Update it when something here stops being true; put history in
`git log` and pull requests, not here. The dated log this file used to hold
(2026-09 to 2026-12) is in
[archive/CURRENT_STATE_LOG_TO_2026-12-07.md](archive/CURRENT_STATE_LOG_TO_2026-12-07.md).

## Runtime

- **Production route:** Cloudflare Workers + D1 + private R2, configured in
  `wrangler.jsonc` ([Cloudflare runtime](architecture/CLOUDFLARE_RUNTIME.md)).
  The VPS, Docker image and Coolify route were removed in #679.
- **Live deploy state** (deployed revision, domains, rollback) is recorded in
  rollout registry #604, not here. A merge to `main` is not a deploy.
- **D1 schema:** 26 migrations in `database/cloudflare/` (latest
  `0026_board_view.sql`). Apply a migration to production D1 **before**
  deploying code that reads its columns.

## Local development and CI

- `npm run dev` (same as `npm run dev:d1`) runs the app on local D1 + R2
  with seeded fixture households (#678; see `SETUP.md`). Nothing touches
  remote Cloudflare. The old Postgres dev server is `npm run dev:pg` until
  step 5 of the retirement plan.
- The Playwright E2E suite runs on local D1 + R2, like production
  (`docs/testing/E2E.md`). PostgreSQL (`docker compose up`) still backs the
  Jest integration tests that have not moved yet. The retirement plan is
  [plans/retire-postgres-dev-ci.md](plans/retire-postgres-dev-ci.md); steps 1
  (D1 is the local default) and 2 (E2E on D1) are done, no app code has been
  removed yet.
- CI on every PR: Build & Test, D1 read smoke, Cloudflare build and bundle
  measurement, E2E viewport shards with screenshot baselines, Android tests,
  GitGuardian. None of these are required checks yet (launch checklist row 8).

## Feature switches that are off in `wrangler.jsonc`

| Switch | What it holds back | To turn on |
|---|---|---|
| `FAMILY_CLAUDE_AI_READY` = `"0"` | Smart Add and Ask (Claude) | Set the `FAMILY_AI_ANTHROPIC_API_KEY` secret, then `"1"` |
| `SHARED_DEVICE_ENABLED` (unset) | Paired fridge tablets | Owner decision, then `"1"` |

Pull requests still open on 2026-12-07 add more: iCloud two-way calendar sync
(#680, off by default, needs a real Apple ID test), simple mode (#677) and
offline chore mark-done for kids (#681).

## What is left before families

The owner steps are in [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md), "Must do
before the first family signs up": email (Mailgun + DNS), a tested D1/R2
restore, the support address in `src/lib/support.ts`, required status checks,
the production CSRF check and a production smoke test. After those, a 3–5
family beta.
