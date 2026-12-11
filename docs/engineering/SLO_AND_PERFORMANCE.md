# SLOs and performance budgets (beta)

Issues: #137 (reliability) and #134 (API contracts). Scope: the design-partner beta of about 5 households on the Cloudflare Worker + D1 runtime (`docs/architecture/CLOUDFLARE_RUNTIME.md`). The earlier VPS/Docker route was retired on 2026-12-07.

This page says how fast and how reliable the app should be during the beta, what we can measure today, and what we cannot measure yet. It adds no new servers, services, cron jobs or schedulers.

**Status: targets, not results.** No number on this page has been measured in production. The recorded API latency baseline is the local dev-server result in [`docs/testing/PERFORMANCE_BASELINE.md`](../testing/PERFORMANCE_BASELINE.md). Core JavaScript measurements use isolated production builds and are recorded separately in [INITIAL_JS_BUDGET.md](../testing/INITIAL_JS_BUDGET.md). Neither supplies production-deployment, physical-device or real-network performance results.

## Current capacity planning boundary — 2026-10-24

[CAPACITY_MODEL.md](../testing/CAPACITY_MODEL.md) defines fabricated cardinalities,
role/device mixes, weighted core traffic, bounded local stages, safety/correctness
stops and the evidence record for #134/#137. It is a planning artifact. A dormant
mixed-load engine was authored in `src/lib/capacity` and removed unrun on
2026-12-08 (it only accepted a Postgres target); see
[CAPACITY_RUNNER.md](../testing/CAPACITY_RUNNER.md). Canonical scenario adapters,
fixture builder/adoption and actual reproducibility/capacity observations remain
unfinished. Existing sequential `perf:baseline` does not run that model.
No QA, workload, provider, telemetry activation or infrastructure/release change
accompanies this update; the historical baseline remains bound to its old source.

## Words used here

- **SLO** (service level objective): a goal we hold ourselves to, like "sign-in works 99% of the time".
- **Availability**: the share of requests (or minutes) that worked. A request "worked" if the server did not answer with a 5xx status and did not time out. A 4xx (wrong password, no access) counts as working: the server did its job.
- **p95 latency**: 95 out of 100 requests are this fast or faster. We use p95 because a few slow requests matter, but one freak request should not.
- **Server time**: from the request reaching the app to the response leaving it. It does not include the phone's network.
- **Error budget**: how much failure the SLO allows. A 99% goal allows 1% bad. While budget is left, we ship features. When it runs out, we fix reliability first.

## Beta SLOs

Measured over a rolling 30 days. Beta size: about 5 households, one Cloudflare Worker, one D1 database.

### Availability

| What      | Routes                                                                                                                                                                              | Goal  | Allowed bad time per 30 days |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------- |
| Sign-in   | `POST /api/auth/login`, `GET /api/auth/me`                                                                                                                                          | 99.0% | about 7 hours 12 minutes     |
| Core API  | `GET /api/chores`, `GET /api/events`, `GET /api/lists`, `GET /api/family/board-version`, `GET /api/device/today` and `/version`, and their common writes (create, update, complete) | 99.0% | about 7 hours 12 minutes     |
| Readiness | `GET /api/health` returns 200                                                                                                                                                       | 99.0% | about 7 hours 12 minutes     |

Why 99.0% and not higher: there is one Worker, one D1 database and a manual owner deploy. A single bad deploy can eat hours before someone rolls back. 99.0% is honest for that setup. Raise it only after we have real numbers and a second instance or faster rollback.

### Latency (server time, p95)

| Route                                                            |                                      p95 goal | Dev-server baseline p95 (2026-09-29, fixtures) |
| ---------------------------------------------------------------- | --------------------------------------------: | ---------------------------------------------: |
| `GET /api/chores`                                                |                                        300 ms |                                        27.1 ms |
| `GET /api/events`                                                |                                        300 ms |                                        38.8 ms |
| `GET /api/lists`                                                 |                                        300 ms |                                        33.4 ms |
| `GET /api/family/board-version` (Today board poll, every ~25 s)  |                                        300 ms |                                        35.8 ms |
| `GET /dashboard/today` (server-rendered page)                    |                                        800 ms |                                       136.0 ms |
| `POST /api/auth/login`                                           | 1000 ms (password hashing is slow on purpose) |                                   not measured |
| Common writes (create/complete chore, tick list item, add event) |                                       1000 ms |                                   not measured |
| `GET /api/health`                                                |                                        200 ms |                                        17.1 ms |

The baseline is a dev server on tiny fixture households, so it is a floor, not a promise. The goals leave room for real households, the production Worker and D1, and cold isolates.

These sit under the product targets in [`FRIDGE_TABLET_PROGRAM.md`](../FRIDGE_TABLET_PROGRAM.md) §22 (for example "server-confirmed common mutations in <=2 seconds p95", which includes the network).

## Error budget for a 5-household beta

- **Goal 99.0%** means 1 in 100 requests (or about 7.2 hours a month) may fail.
- **Rough traffic:** a Today board left open polls about 144 times an hour. Five households with one open board for 12 hours a day, plus normal use, is roughly 10,000 to 20,000 requests a day, or 300,000 to 600,000 a month. 1% of that is 3,000 to 6,000 failed requests.
- **What spends it fast:** a 30-minute outage uses about 7% of the month's budget. A deploy that serves 5xx for 2 hours uses about 28%.

What we do with it:

| Budget used this month | Action                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Under 50%              | Normal. Ship features.                                                                                                     |
| 50% to 100%            | Next PRs that touch the failing area need a fix or a test for the cause first. Write a short note in the incident runbook. |
| Over 100%              | Stop feature releases. Only reliability fixes ship until the 30-day window is back under goal. Tell Cameron.               |

Some failures are never "budget". A data leak between households, a lost write, or private data on the shared tablet is a release blocker, even if it happened once (`AGENTS.md`, "Security and privacy").

## What is measured today, and how

| Signal                 | How it works                                                                                                                                                                                            | Where to see it                               | Gaps                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Health route           | `/api/health` runs `SELECT 1` on D1 (`src/app/api/health/route.ts`) and returns 200 `healthy` or 503 `degraded`. It adds `X-Release-Commit` only when `RELEASE_SHA` is set in the Worker environment (production `wrangler.jsonc` does not set it). | `curl` on the public URL | Nothing calls it on a schedule and nobody is alerted. |
| Deploy gate            | CI builds the production Worker on every PR and main push without deploying it. Deployment is a separate owner action (`docs/engineering/CI_AND_RELEASE.md`, `docs/architecture/CLOUDFLARE_RUNTIME.md` "Release and recovery"). | GitHub Actions run log; Cloudflare dashboard, the Worker's Deployments | Only checked at deploy time, not between deploys. |
| Worker and D1 metrics  | Standard Cloudflare dashboard metrics: Worker requests, errors, CPU time and duration; D1 queries, rows read/written and query duration. | Cloudflare dashboard: the Worker's Metrics; D1 `herewoven` Metrics | Owner account access only. Not split per route; retention is Cloudflare's, not ours. |
| Request ids            | Every response through `src/middleware.ts` has `X-Request-Id` (`src/lib/request-id.ts`). Adopted error bodies repeat it as `requestId`.                                                                 | Browser dev tools, bug reports                | None for this purpose.                                                                                                                                                   |
| Server errors          | Unexpected route failures write one JSON line `{ event: 'route.error', route, requestId, errorName, ... }` (`logRouteError`, `src/lib/api-error.ts`). No private content.                               | Workers Logs (dashboard), or `wrangler tail` live | `wrangler.jsonc` turns on Workers Logs for the app's own `console` lines only: invocation logs are off and query strings are redacted, so tokens in URLs are not stored. Retention is Cloudflare's plan default (7 days on Workers Paid), so a 30-day history still needs Logpush. |
| Route timing           | `withRouteTelemetry` writes `{ event: 'http.request', route, status, durationMs, ... }` when `ROUTE_TIMING_LOG=1`.                                                                                      | `wrangler tail`                               | Off by default. Wrapped routes today: audit, capabilities, chores, events, lists, search, version, users/preferences, family/board-version, auth/login, device/today and device/today/version. |
| Local latency baseline | `npm run perf:baseline` times 10 endpoints against a local server on fixture data and prints p50/p95/max.                                                                                               | Terminal; record in `PERFORMANCE_BASELINE.md` | Local only (it refuses non-loopback targets). No production-build API latency numbers yet.                                                                                           |
| Slow queries           | Removed with PostgreSQL (`PRISMA_QUERY_TIMING` no longer exists). Use `EXPLAIN QUERY PLAN` on the local D1. | Local terminal | No query timing log on D1. |
| Beta product metrics   | `npm run beta:scorecard` reads daily counts per household.                                                                                                                                              | Terminal                                      | Product use, not reliability.                                                                                                                                            |

### Not measured yet

- **Uptime between deploys.** Nothing checks `/api/health` on a schedule. If the site goes down at night, nobody knows until a family says so.
- **Availability numbers.** We have no count of good vs. bad requests over 30 days. The SLO tables above cannot be scored yet.
- **Observed core-route latency in production.** Source now wraps chores/events/lists GET, family board-version GET, login POST, device Today GET and device Today/version GET with the default-off `withRouteTelemetry`. That source instrumentation is not proof of current production activation or collected timings. `/dashboard/today` rendering and other unwrapped handlers need separate coverage; no production latency result is established here.
- **Client-side speed.** No Web Vitals (time to first paint, interaction delay) from real phones or the fridge tablet.
- **Android crashes and ANRs** (app not responding).
- **Wider client performance.** The automated core JavaScript gate covers Today, calendar, chores, lists, meals and settings in cold fixture contexts. Other dashboard routes, images, real-device/warm-launch/tap/network timings and production field performance still need their own evidence.
- **Log history.** Workers Logs keeps the app's error and warning lines for Cloudflare's plan default (7 days on Workers Paid), so a month of history does not exist without Logpush.

## Web client performance budgets

The first-load JavaScript limits are automatically enforced for six core routes by the production-build browser gate below. The 300 KB target still applies to other dashboard routes, but they are not covered by that gate. Warm launch, interactive/tap timings and image targets remain separate acceptance work; no numeric target is changed.

| Budget                                                            | Target                                                                  | Why                                                                                |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| JavaScript for `/dashboard/today` (first load, compressed)        | 250 KB or less                                                          | The fridge tablet is a mid-range Android device that keeps this page open all day. |
| JavaScript for any other dashboard route (first load, compressed) | 300 KB or less                                                          | Phones on mobile data.                                                             |
| Cached Today board visible after warm launch                      | 2 s or less                                                             | `FRIDGE_TABLET_PROGRAM.md` §22                                                     |
| Today board interactive on normal Wi-Fi                           | 3 s or less                                                             | `FRIDGE_TABLET_PROGRAM.md` §22                                                     |
| Tap feedback (local toggle)                                       | 100 ms or less                                                          | `FRIDGE_TABLET_PROGRAM.md` §22                                                     |
| Board polling                                                     | One small version check about every 25 s, only while visible and online | Already built (`src/lib/board-sync.ts`). Do not add more polling.                  |
| Images                                                            | Sized for their slot; lazy outside the first screen                     | `FRIDGE_TABLET_PROGRAM.md` §22                                                     |

New big dependencies (charts, editors, date libraries) on a dashboard route should say in the PR how much JS they add.

## How to check

All of these use tools already in the repo, the Wrangler CLI or the Cloudflare dashboard. None changes production.

**Is the site up, and which build is it?** (public, read-only; `family.ashbi.ca` reaches the same Worker through the legacy alias)

```bash
curl -sS -D - -o /dev/null https://herewoven.com/api/health | grep -iE '^HTTP|^x-release-commit'
curl -sS https://herewoven.com/api/version
```

**How fast are the key routes?** (local, on fixtures; steps in `docs/testing/PERFORMANCE_BASELINE.md`)

```bash
PERF_BASE_URL=http://localhost:3161 npm run perf:baseline
```

Compare p95 with the latency table above. Compare dev numbers only with dev numbers.

**What failed on the server?** (read-only and live: the owner runs it with an authenticated Wrangler. `wrangler tail` shows only requests from the moment it starts.)

```bash
npx wrangler tail --format json \
  | jq -c '.logs[]?.message[]? | fromjson? | select(.event == "route.error") | .route'
```

For past traffic use the Cloudflare dashboard: the Worker's Metrics (requests, errors, CPU time) and the D1 `herewoven` Metrics (queries, rows, query duration).

Look up one report by its request id (only while a tail is running when it happens):

```bash
npx wrangler tail --format json --search '<id from the report>'
```

**p95 for a timed route** (only when `ROUTE_TIMING_LOG=1` is set; turning it on in production is an environment change that needs Cameron's approval). Save a tail to `tail.json` for a while, then:

```bash
jq -r '.logs[]?.message[]? | fromjson? | select(.event == "http.request" and .route == "/api/search") | .durationMs' tail.json \
  | sort -n | awk '{a[NR]=$1} END { if (NR) print "p95:", a[int(NR*0.95 + 0.999)] }'
```

**Do API errors keep the `{ error }` shape?**

```bash
npx jest src/app/api/__tests__/error-envelope.test.ts --ci
```

**Core bundle size:** use the isolated fixture/database prerequisites in [E2E.md](../testing/E2E.md), then run `npx playwright test e2e/initial-js-budget.spec.ts` against the production build. The attachment measures decoded bodies of actual initial script requests with consistent default gzip, including hydration and initial automatic prefetch. Network transfer totals or whole-manifest unions are different measurements and cannot replace this gate. Record its route/asset sizes in PRs that change startup dependencies.

Issue #413 implements an automated cold-navigation gzip check for the six core dashboard routes in the existing production-build CI browser suite. Its measurement rules, commands and limits are in [INITIAL_JS_BUDGET.md](../testing/INITIAL_JS_BUDGET.md). This is a JavaScript budget check; wider production SLO and physical-device results are still required.

## Follow-ups and status

Remaining work needs its own scoped issue. None adds a cron job. Source implementation, local checks, protected merge and production acceptance remain distinct.

1. Core-route timing adoption exists in current source (historical #417/#418): `GET /api/chores`, `/api/events`, `/api/lists`, `/api/family/board-version`, `POST /api/auth/login`, `GET /api/device/today` and `/api/device/today/version` use the existing default-off `withRouteTelemetry`. Actual-handler tests verify preserved responses/cookies and content-free fixed templates. See `OBSERVABILITY.md` for the command and exact fields. This supplies instrumentation only; production activation, representative production latency/history and the wider SLO criteria remain open.
2. Ask Cameron whether to turn on `ROUTE_TIMING_LOG=1` (maybe with `ROUTE_TIMING_SAMPLE_RATE=0.2`) in production. Environment change: needs approval.
3. An outside uptime check of `/api/health` with an alert. Needs Cameron's approval for the provider (a free self-hosted or hosted pinger) and where alerts go.
4. Keep more log history so a 30-day SLO can be scored. Workers Logs is on (approved by Cameron, 2026-12-11) with 7-day retention; 30 days needs Logpush. A configuration change: needs Cameron's approval.
5. Record a production-build baseline in `PERFORMANCE_BASELINE.md` on the CI runner.
6. Implemented in #413 / #414 as the fail-closed cold-navigation browser gate and gzip helper, rather than an unrelated static-file/manifest sum. It enforces the original 250,000/300,000-byte limits for six routes at six viewports. See [INITIAL_JS_BUDGET.md](../testing/INITIAL_JS_BUDGET.md) for source/build identities and exact-head hosted results; wider route/device/network/SLO acceptance stays open.
7. Client Web Vitals from the fridge tablet and phones, content-free, after a privacy review (`OBSERVABILITY.md` "Privacy review").
8. API errors: add the flat `code` and `requestId` fields to the shared helpers (`src/lib/api-auth.ts`, `feature-gate-server.ts`, rate-limit responses), as planned in `OBSERVABILITY.md` "Incremental adoption plan" step 2. The new error-envelope test only checks bodies written inline in route files; bodies built by helpers or with a computed status are not checked.
