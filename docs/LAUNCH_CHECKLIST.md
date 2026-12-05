# Beta Launch Checklist

Current verified repository/CI state: [CURRENT_STATE.md](CURRENT_STATE.md). Temporary execution belongs in
live #377/issue/PR records. [Archived dated refreshes](archive/execution-refreshes/2026-10-09-before-422-launch-checklist.md) preserve the earlier observations.
The original contract/checklist/source requirements below remain unchanged; source completion does not
establish production, provider, native/device or household acceptance.

## Canonical final-candidate acceptance — 2026-10-25

#377 now also owns the complete original #105 final-candidate checklist and the
full #364 live-smoke packet: [retained work packet](https://github.com/camster91/family-planner/issues/377#issuecomment-6400519982).
#105 is closed as a duplicate tracker, not as passed QA. All original role/privacy/
notification/viewport/orientation/keyboard/44px/reduced-motion/zoom/reflow, Android
installation, live smoke/offline/theme, privacy-safe screenshot/log and P0/P1
promotion-blocking requirements remain open there. #139 separately owns reusable
QA infrastructure. This consolidation ran no QA or release operations.

## Current candidate boundary — 2026-10-26

The recovered local follow-through remains unpushed, unverified and unreleased.
Older “Ready in code” and dated pass records below describe their original
baseline/candidates; they do not accept this changed tree. #377 now separates
its original launch requirements from linked historical execution reports.
All current tests/checks/build/browser/CI, migration and release actions remain
deferred. No historical merge, activation recommendation or old report supplies
new deployment/provider/scheduler authorization.

## Must do before the first family signs up

Updated 2026-12-05 for the Cloudflare runtime; older sections below may still describe the retired Coolify/VPS route.

| # | Item | Who | How | Status |
|---|------|-----|-----|--------|
| 1 | Production is running the current `main` | Owner | Release the immutable Cloudflare CI artifact for the merged revision (`architecture/CLOUDFLARE_RUNTIME.md`, rollout registry #604); then `/api/version` reports that revision and `/api/health` is healthy. A merge is not a deploy | Open. Not re-verified for current `main` since the 2026-10-29 Cloudflare cutover. The Coolify source-build path is retired |
| 2 | Email sends | Owner | Mailgun domain, DNS (SPF, DKIM, DMARC), sending key in production, open and click tracking off (`runbooks/TRANSACTIONAL_EMAIL.md`) | Open. Without it a new parent cannot verify their email, so cannot sign in, and invites fail. The privacy page says Mailgun open and click tracking is off |
| 3 | Client IP for rate limits is right | Owner | On Workers, leave `TRUSTED_PROXY_HOPS` unset: the Worker rebuilds one forwarding hop from `cf-connecting-ip` and drops client-sent forwarding headers (`architecture/CLOUDFLARE_RUNTIME.md`) | Open: confirm it is unset in the production Worker's variables |
| 4 | A production recovery point exists and a restore has been tested | Owner | A fresh D1 recovery point or export plus private R2 recovery, restored into an isolated database (`runbooks/BACKUPS.md`, "Current runtime: Cloudflare D1"). The PostgreSQL timer is not for D1 | Open |
| 5 | Support contact | Owner | Fill in `<SUPPORT_EMAIL>` in `product/BETA_OPERATIONS.md`, on the privacy page and in `src/lib/support.ts` (shown on the in-app Help page, `/dashboard/help`). How to handle requests: `runbooks/SUPPORT.md` | Open |
| 6 | Privacy page names Mailgun | Agent | The privacy page names Mailgun and what it receives, and says its open and click tracking is off | Done 2026-10-02. Row 2 must keep tracking off so the page stays true |
| 7 | Smoke test on production after the deploy | Owner, with an agent | Register a test parent, verify by email, create a household, invite a child, assign and complete a chore; then delete the test household | Open. The same journey runs in the E2E workflow (`e2e.yml`, `e2e/signup.spec.ts`), which is informational, not a required check: a merge does not prove it passed, so check that run or do this smoke test |
| 8 | Pull requests cannot merge with failing CI | Owner | GitHub, Settings, Branches, `main`: require the Build & Test and E2E summary checks, plus "D1 read smoke (full)" once #665 merges. Today none are required, so a PR labelled `auto-merge` merges even with red CI | Open |
| 9 | CSRF protection runs in production | Owner, with an agent | Send one cookie-authenticated `POST /api/...` without `X-CSRF-Token` to herewoven.com and expect 403 with an `X-Request-Id` header. The check lives only in the Node-runtime middleware | Open |

## Ready in code (done)

- Sign up, verify (with a confirm step so mail scanners cannot use up the link), sign in, password reset, invites and joining with a family code.
- Household isolation and role checks on every API route, with two-household tests.
- Account and household deletion, data export, notification preferences, audit history.
- Privacy: page views are not stored; beta usage counts are off per household by default and hold no content.
- Security: rate limits on sign-in and password routes, same-origin redirects only, secret scanning in CI, the server refuses to start without `JWT_SECRET` or `DATABASE_URL`.
- Error, empty and offline states on the main pages; narrow screen and 200% zoom checks in CI.
- Backup retention matches the privacy page (about five weeks).
- In-app Help for parents and a support runbook (`runbooks/SUPPORT.md`); the support address is one constant in `src/lib/support.ts`.
- A parent can remove a household member (their sessions end at once) and get a new family code if the old one leaked (O-34).
- Five full code reviews on 2026-10-01; every finding was fixed in #320 to #326.

## Can wait until after the first families

- Turning the Content-Security-Policy from report-only to enforced, after real phone and tablet sessions show no violations (decision O-27).
- Shared fridge tablet on real devices (#242), Play Store build (#138, #160), app icon (#163).
- AI features, weather, calendar sync and email import: all off until the owner approves the provider, terms and spend (#123, #124, #125, #144).
- Per-household time zone (decision O-31).
- Legacy meal and shopping table cleanup (#254), after the backfill and a quiet release cycle.

## Running the beta

Recruiting, consent, the private cohort map, weekly scorecards and exit interviews are in `product/BETA_OPERATIONS.md` (#107, #108).
