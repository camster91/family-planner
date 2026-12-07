# Family Planner - Local Setup

This guide covers a local development checkout. Production runs on Cloudflare Workers; see [docs/architecture/CLOUDFLARE_RUNTIME.md](docs/architecture/CLOUDFLARE_RUNTIME.md). Exact versions and scripts are defined in `package.json`; if this guide disagrees with executable source, the source wins.

## Prerequisites

- **Node.js 22** (pinned in `.nvmrc`; `package.json` engines require node >= 22 and npm >= 10). The fixture commands need Node 22.18 or newer.
- **Git**.
- Only for the PostgreSQL appendix (Jest DB integration tests, `npm run dev:pg`): **Docker** with Compose for a local PostgreSQL 17.

## 1. Clone and install

```bash
git clone https://github.com/camster91/family-planner.git
cd family-planner
nvm use        # reads .nvmrc
npm ci         # installs exactly what package-lock.json records (same as CI)
```

`setup.sh` / `setup.bat` perform the install and create `.env.local` for you.

## 2. Run the app (local D1 + R2)

Production runs on Cloudflare D1 + private R2, and so does local development.
No database server, Docker or `.env` file is needed.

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
- Seeds the #154 fixture households (`src/lib/fixtures/dataset.ts`, the same data as `fixtures:seed` and E2E) anchored to today. Sign in as `parent.a@example.test` with the shared fake fixture password from [docs/testing/TEST_DATA.md](docs/testing/TEST_DATA.md).
- Starts the private password-compute Worker with `wrangler dev --local`, then `next dev` with `HEREWOVEN_STORAGE=d1`. `next.config.js` binds the local D1 (`DB`), R2 (`UPLOADS`) and password service only when this script sets `HEREWOVEN_LOCAL_D1_CONFIG`.

How it differs from the Postgres path:

| | Postgres (`npm run dev:pg`, appendix) | Local D1 (`npm run dev`) |
| --- | --- | --- |
| Database | Docker Postgres, `DATABASE_URL` | Miniflare D1 file under `.wrangler/local-dev/state` |
| Schema | `scripts/migrate.js` | `database/cloudflare/*.sql` (production migrations) |
| Uploads | Local disk paths | Local R2 bucket |
| Passwords | In-process bcrypt | Private password-compute Worker (as in production) |
| Seed | `FIXTURES_ALLOW=1 npm run fixtures:seed` | Automatic on first run; `dev:d1:reset` to start over |
| Secrets | `.env.local` | None needed; a fabricated local `JWT_SECRET` is used unless you set one |

Windows: `workerd` cannot start or open its SQLite files past the 260-character
path limit. Keep the checkout path short (for example `C:\src\family-planner`).
If it is long, map it to a drive letter (`subst W: <checkout>` and run from
`W:\`) and set `HEREWOVEN_LOCAL_D1_STATE` to a short folder such as
`%TEMP%\herewoven-d1`.

Limits: it is `next dev`, not the built Worker, so Worker-only code
(`src/cloudflare/app-worker.mjs`, the compute-pool Durable Objects) is not
exercised; use `scripts/cloudflare/local-runtime.mjs` with a built runtime for
that. E2E runs on local D1 too (`docs/testing/E2E.md`). Jest DB integration
tests still need Postgres (appendix below); see
[docs/plans/retire-postgres-dev-ci.md](docs/plans/retire-postgres-dev-ci.md).


## Everyday commands

```bash
npm run lint
npm run typecheck
npm test                  # Jest
npm run validate          # typecheck + prisma validate
npm run verify:app        # full local gate in release order
npx prisma studio         # browse data (needs DATABASE_URL exported)
```

Before opening a PR, follow [CONTRIBUTING.md](CONTRIBUTING.md) and `docs/engineering/DEFINITION_OF_DONE.md`.

## Authentication

Self-hosted JWT sessions: `/api/auth/register` and `/api/auth/login` set a `session_token` cookie; `src/middleware.ts` gates `/dashboard` and the auth routes. Roles are `parent`, `teen` and `child`. Implementation: `src/lib/auth.ts`, `src/lib/api-auth.ts`. There is no Supabase auth; `src/lib/supabase/` is a legacy name only.

## Common issues

- **`npm run dev` fails to start workerd on Windows**: the checkout path is too long; see the Windows note in step 2 (`subst` + `HEREWOVEN_LOCAL_D1_STATE`).
- **Local data looks wrong or stale**: `npm run dev:d1:reset` rebuilds the local D1/R2 state from the migrations and fixtures.
- (Postgres appendix) **`docker compose` fails with "set DATABASE_URL" / "set JWT_SECRET"**: fill in those values in `.env`; Compose checks them even when you start only `postgres`.
- (Postgres appendix) **Database connection errors from the host**: the host-side `DATABASE_URL` must use `localhost`, not `postgres`.
- (Postgres appendix) **`fixtures:seed` refuses**: set `FIXTURES_ALLOW=1`, make sure `NODE_ENV` is not `production`, and use a loopback host; see the guard rules in `docs/testing/TEST_DATA.md`.
- **Stale Prisma client**: run `npx prisma generate` and remove `.next/`.
- **Persistent 401s**: check `JWT_SECRET` and clear cookies; changing the secret signs out every session.

## Appendix: PostgreSQL development path (being retired)

PostgreSQL is no longer the default. It is still needed for the Jest DB
integration tests (`RUN_DB_INTEGRATION=1`) and the release.yml Postgres jobs
until steps 3–5 of [docs/plans/retire-postgres-dev-ci.md](docs/plans/retire-postgres-dev-ci.md)
land. `npm run dev:pg` runs the old `next dev` against `DATABASE_URL` until then.

### A1. Start PostgreSQL

`docker-compose.yml` runs only the development database and reads `POSTGRES_PASSWORD` from `.env`.

```bash
cp .env.example .env
# Edit .env:
#   POSTGRES_PASSWORD=<openssl rand -hex 16>
docker compose up -d postgres
```

The database is published on `127.0.0.1:5432` only.

If you have an old `postgres_data` volume from the previous `postgres:16` image, PostgreSQL 17 cannot open it; dump/restore it or remove the throwaway volume first (see the note in `docker-compose.yml`).

### A2. Point the host-side app at the database

Next.js on your machine reaches the database via `localhost`. Next.js loads `.env.local` over `.env`:

```env
# .env.local
DATABASE_URL=postgresql://family_planner:<POSTGRES_PASSWORD>@localhost:5432/family_planner_dev
JWT_SECRET=<at least 32 characters>
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

A database name containing `dev` keeps it clearly separate and is accepted by the fixture guard. See `.env.example` and the README environment table for optional variables.

### A3. Create the schema

The schema is applied by `scripts/migrate.js`, an idempotent script that CI also runs. It creates the database if missing, creates/alters tables, then applies every `database/migration-*.sql` file in order.

`scripts/migrate.js`, the Prisma CLI and the fixture commands do **not** read `.env` files, so export `DATABASE_URL` in your shell:

```bash
export DATABASE_URL=postgresql://family_planner:<POSTGRES_PASSWORD>@localhost:5432/family_planner_dev
node scripts/migrate.js
npx prisma generate
```

Do not use `prisma db push` as a migration path. Schema changes must update `prisma/schema.prisma` and `scripts/migrate.js` (or a new idempotent `database/migration-*.sql`) together; see the header of `scripts/migrate.js`.

### A4. Optional: load fixture households

```bash
FIXTURES_ALLOW=1 npm run fixtures:seed    # idempotent
FIXTURES_ALLOW=1 npm run fixtures:reset   # removes fixture-owned rows only
```

The command refuses production-like targets. Accounts, the shared fake password and the guard rules are in [docs/testing/TEST_DATA.md](docs/testing/TEST_DATA.md).

### A5. Run the app on Postgres

```bash
npm run dev:pg    # next dev against DATABASE_URL on http://localhost:3000
```

Register at `/register` (or sign in with a fixture account) and create or join a family.
