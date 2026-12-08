# Family Planner - Local Setup

This guide covers a local development checkout. Production runs on Cloudflare Workers; see [docs/architecture/CLOUDFLARE_RUNTIME.md](docs/architecture/CLOUDFLARE_RUNTIME.md). Exact versions and scripts are defined in `package.json`; if this guide disagrees with executable source, the source wins.

## Prerequisites

- **Node.js 22** (pinned in `.nvmrc`; `package.json` engines require node >= 22 and npm >= 10). The fixture commands need Node 22.18 or newer.
- **Git**.

No database server or Docker is needed. PostgreSQL is fully retired.

## 1. Clone and install

```bash
git clone https://github.com/camster91/family-planner.git
cd family-planner
nvm use        # reads .nvmrc
npm ci         # installs exactly what package-lock.json records (same as CI)
```

`setup.sh` / `setup.bat` perform the install and create `.env.local` for you.

## 2. Run the app (local D1 + R2)

Production runs on Cloudflare D1 + private R2, and so do local development,
Jest and E2E. No database server, Docker or `.env` file is needed.

```bash
npm run dev            # same as dev:d1: migrate + seed on first run, then start on http://localhost:3000
npm run dev:d1:reset   # wipe local D1/R2 state, migrate and reseed (no server)
npm run dev:d1:setup   # apply new migrations / seed if never seeded (no server)
npm run dev:d1:smoke   # fresh state, start, sign in, load /dashboard, stop (CI uses this)
```

Options (after `--`, for example `npm run dev -- --port 3001`): `--port 3001`, `--reseed` (refresh the demo rows),
`--anchor 2026-01-05T12:00:00Z` (pin dates instead of using today).

What it does (`scripts/cloudflare/local-dev.mjs`, plain Node, works on Windows and Linux):

- Writes a local-only Wrangler config to `.wrangler/local-dev/` (gitignored): no account id, a fabricated database id, the production `vars` with `NEXT_PUBLIC_APP_URL` set to localhost.
- Applies every migration in `database/cloudflare/` with `wrangler d1 migrations apply --local`. Nothing ever runs with `--remote`.
- Seeds the #154 fixture households (`src/lib/fixtures/dataset.ts`, the same data the E2E server seeds) anchored to today. Sign in as `parent.a@example.test` with the shared fake fixture password from [docs/testing/TEST_DATA.md](docs/testing/TEST_DATA.md).
- Starts the private password-compute Worker with `wrangler dev --local`, then `next dev`. `next.config.js` binds the local D1 (`DB`), R2 (`UPLOADS`) and password service only when this script sets `HEREWOVEN_LOCAL_D1_CONFIG`.

Windows: `workerd` cannot start or open its SQLite files past the 260-character
path limit. Keep the checkout path short (for example `C:\src\family-planner`).
If it is long, map it to a drive letter (`subst W: <checkout>` and run from
`W:\`) and set `HEREWOVEN_LOCAL_D1_STATE` to a short folder such as
`%TEMP%\herewoven-d1`.

Limits: it is `next dev`, not the built Worker, so Worker-only code
(`src/cloudflare/app-worker.mjs`, the compute-pool Durable Objects) is not
exercised; use `scripts/cloudflare/local-runtime.mjs` with a built runtime for
that. E2E runs on local D1 too (`docs/testing/E2E.md`). Jest runs its
`*.d1.test.ts` suites on an in-memory D1 (`src/__tests__/helpers/d1-harness.ts`).
How Postgres was retired: [docs/plans/retire-postgres-dev-ci.md](docs/plans/retire-postgres-dev-ci.md).


## Everyday commands

```bash
npm run lint
npm run typecheck
npm test                  # Jest (unit suites and *.d1.test.ts suites)
npm run validate          # typecheck + prisma validate
npm run verify:app        # full local gate in release order
```

`prisma/schema.prisma` is only the type source for the generated D1 read
client. Schema changes are new SQL files in `database/cloudflare/`.

Before opening a PR, follow [CONTRIBUTING.md](CONTRIBUTING.md) and `docs/engineering/DEFINITION_OF_DONE.md`.

## Authentication

Self-hosted JWT sessions: `/api/auth/register` and `/api/auth/login` set a `session_token` cookie; `src/middleware.ts` gates `/dashboard` and the auth routes. Roles are `parent`, `teen` and `child`. Implementation: `src/lib/auth.ts`, `src/lib/api-auth.ts`. There is no Supabase auth; `src/lib/supabase/` is a legacy name only.

## Common issues

- **`npm run dev` fails to start workerd on Windows**: the checkout path is too long; see the Windows note in step 2 (`subst` + `HEREWOVEN_LOCAL_D1_STATE`).
- **Local data looks wrong or stale**: `npm run dev:d1:reset` rebuilds the local D1/R2 state from the migrations and fixtures.
- **Stale Prisma client**: run `npx prisma generate` and remove `.next/`.
- **Persistent 401s**: check `JWT_SECRET` and clear cookies; changing the secret signs out every session.
