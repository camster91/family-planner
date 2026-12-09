# Local load test (#137)

A closed-loop load test against the **local D1 dev server**. It seeds fabricated
households, drives many signed-in sessions through eight weighted scenarios,
and writes a report. It follows `CAPACITY_MODEL.md`, simplified where noted
below. It replaces the removed, never-run engine described in
`CAPACITY_RUNNER.md`.

## Run it

```bash
npm run dev:d1:setup                       # once: local D1 config, migrations, demo fixtures
npm run load:seed -- --stage smoke         # write fabricated load households into local D1
npm run dev                                # start the local server (second terminal)
npm run load:test -- --stage smoke         # run; prints the report
```

- **Stages:** `smoke` (2 households / 4 sessions, 30 s), `reference` (2 / 1),
  `beta` (5 / 10), `contention` (20 / 50, hot household), `ceiling` (50 / 100).
  Seed with the same `--stage` you run.
- **Seed size:** `--scale 0.1` shrinks the big per-household counts for a
  quick try. `--profile calendar|grocery|history` seeds one skewed profile
  only. From 10 households up the mix is 70% ordinary and 10% of each skewed
  profile.
- **Target:** `LOAD_BASE_URL` (default `http://localhost:3000`). Anything that
  is not loopback is refused, and so is `NODE_ENV=production`.
- **Output:** the report goes to `.wrangler/load-test/<stage>-<time>.md` and
  `.json`, which are gitignored. The exit code is 0 only when the stage
  completed without a stop.

## Safety

- Seeding only writes to the local dev D1 state, through `wrangler --local`.
  The config must carry the fabricated local database id. It never uses
  `--remote`.
- Every seeded id starts with `lt_`. Re-seeding deletes only `lt_` rows first.
- Sessions are minted with the local dev signing secret (the same fabricated
  value `local-dev.mjs` gives the server). There are no logins, so login rate
  limits are not bypassed. Authorization and rate limits on every route stay
  on.
- Every household's text carries its own marker. If any response contains
  another household's marker, the scenario is `unsafe` and the run stops at
  once.
- Reports hold fixed route labels, counts and timings only. They never hold
  URLs, ids, emails, cookies or bodies.

## Outcomes and stop rules

Each scenario ends in one of these outcomes:

- `ok`;
- `refused`: an expected role 403, a rate-limit 429, or a feature that is off;
- `unavailable`: there is no local provider, for example AI. Nothing is faked;
- `failed`;
- `unknown`: a timeout or transport error;
- `unsafe`.

The run stops on:

- any unsafe outcome;
- unexpected 5xx, transport failures, or failed or unknown scenarios above 1%
  of the last 60 s of requests (after the first measured minute, with at least
  100 requests in the window);
- a scenario past its 60 s deadline;
- Ctrl-C.

These are test stop rules. They are not product SLOs.

## Providers

The assistant scenario never fakes a model reply. A child gets 403
(`refused`). With no provider configured it is `unavailable`. Do not start the
server with a real `CAPTURE_AI_KEY` in your shell: then `POST /api/assistant`
would call a live model. The runner cannot see the server's environment.

## Limits (read before quoting numbers)

- **Server:** `npm run dev` is `next dev`, which compiles on first hit and is
  much slower than a production build. Compare runs only with each other, and
  use the warmup.
- **Measurement:** the load is closed-loop, so arrivals drop when the server
  slows. A low error rate is not proof of throughput. The timings are
  client-side only. There are no server CPU or memory figures, database query
  counts or lock data.
- **Dataset and scenarios:** the dataset leaves out meal-prep, receipts,
  credit and some other dimensions (see `SKIPPED` in
  `src/lib/load-test/dataset.ts`). Shared-device traffic and provider fakes
  are not included.
- **Leftovers:** some writes by teens and children stay behind, for
  example grocery items and events they may create but not delete. Re-seed
  between runs. Seeding deletes every `lt_` household's rows first.
- **Scale:** one machine. Never extrapolate to production or to large
  concurrent-session numbers.

## First runs (2026-12-09, `next dev`, one laptop)

These are dev-server numbers. Use them to compare later runs, not as product
latency.

- **smoke** (2 households / 4 sessions): completed. There were 0 failed,
  unknown or unsafe outcomes; the refusals were the expected role 403s.
- **beta** (5 households / 10 sessions): stopped on the error-rate rule
  after 6 of 10 measured minutes.
  - **Outcomes:** 394 scenario starts, with 352 ok, 22 expected refusals,
    16 unavailable (assistant, no provider), 4 unknown, 0 failed and 0
    unsafe.
  - **What stopped it:** all 4 unknowns were `GET /dashboard/today` hitting
    the 15 s request deadline. Today had a median of 6.9 s and p95 of 13.8 s,
    and returned about 100 KiB of HTML per load. Every other route stayed at
    about 2 s or less at p95, apart from rare spikes.
  - **First measured bottleneck:** the Today page under concurrent load.
    Check it against a production build (`next build` + `next start`) before
    treating it as a product problem.

## Code

- `src/lib/load-test/types.ts`: the shared contract.
- `src/lib/load-test/dataset.ts`: the fabricated households and SQL.
- `src/lib/load-test/engine.ts`: stages, session picking, the closed loop, stop
  rules and the report.
- `src/lib/load-test/scenarios.ts`: the eight scenarios.
- `scripts/load-test.mjs`: the CLI (seed and run).
