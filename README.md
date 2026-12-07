# Herewoven

One calm home for the whole household: chores, calendar, meals, groceries and lists, shared between parents and kids, with a fridge-tablet mode for the kitchen.

![Herewoven](public/brand/woven-grove/logos/herewoven-horizontal.png)

**Live:** https://herewoven.com (installed Android clients still use https://family.ashbi.ca, served by an alias Worker)

**Contributors and agents:** start with [AGENTS.md](AGENTS.md) and [docs/START_HERE.md](docs/START_HERE.md). [CURRENT_STATE.md](docs/CURRENT_STATE.md) records implementation and external gates; the [launch checklist](docs/LAUNCH_CHECKLIST.md) tracks production acceptance. This repository is `camster91/family-planner`; legal and transactional-email naming remain owner decisions (#372).

## What it does

Herewoven brings the everyday logistics of a busy household into one place. Parents plan the week, kids see their own missions, and a wall-mounted tablet can show the day at a glance. A new household starts simple (chores, calendar, lists, family, meals and emergency info) and parents turn on more sections only when they need them.

## Features

**Everyday**
- **Today board:** today's events, dinner tonight, groceries to buy and each child's chores on one screen
- **Chores:** assign, schedule recurring chores, and let kids complete them with an optional photo for a parent to verify or reject
- **Picture routines** for young kids, and a kid view with today's missions and earlier chores
- **Family calendar:** shared events, read-only ICS import, and optional two-way Google and Outlook sync
- **Meals, recipes and groceries:** plan dinners, send recipe ingredients to the grocery list (with undo), and sort groceries by store section
- **Shared lists** for groceries, to-dos and packing

**Fridge and tablet**
- **Fridge mode:** a 16:10 hub with member colours, opt-in weather and a calm night display
- **Shared household device:** when server-enabled (`SHARED_DEVICE_ENABLED` defaults off in the production template), pair a kitchen tablet with its own scoped session, separate from personal accounts

**Optional sections** (off until a parent turns them on)
- Points, streaks, leaderboard and a rewards catalog
- Budget, projects, birthdays and anniversaries, wishlist
- Locations, pickups, allowance, travel mode
- Sick days and medication log, babysitter handoff with a printable sitter brief
- Food inventory with expiry dates, "use soon" and "what can I cook"
- Notes, messaging and analytics (analytics and rewards need Points & streaks)

Emergency contacts and their printable fridge card are on for new households. Existing households retain their previous settings; [src/lib/features.ts](src/lib/features.ts) defines defaults and dependencies. Features control availability; role restrictions still apply.

**Also**
- Parent, child and teen roles, plus separate scoped shared-device sessions; household isolation is a release gate
- English and Spanish, with regional date/time formatting follow-ups tracked in #374
- "Download my data" export, per-member quiet hours, and Undo for supported actions
- Optional AI-assisted capture: import events from text, a photo or a PDF, always reviewed before saving
- Android app shell built with Capacitor

## Tech stack

| Area | Technology |
|---|---|
| Framework | Next.js 16 (App Router), React 18 |
| Language | TypeScript (strict) |
| Database | Cloudflare D1 in production, local development and E2E; PostgreSQL via Prisma 7 only for the Jest DB integration tests (being retired) |
| Auth | Self-hosted JWT session cookies (bcryptjs, jsonwebtoken) |
| UI | Tailwind CSS with design tokens, lucide icons |
| Validation | Zod |
| Calendar | ical.js |
| Mobile | Capacitor 8 (Android) |
| Testing | Jest, Testing Library, Playwright with axe-core |
| Delivery | Cloudflare Workers (D1, R2), GitHub Actions |

## Getting started

Requires Node.js 22 (see `.nvmrc`). Local development runs on local Cloudflare D1 + R2 (Miniflare), the same storage as production; no Docker or database server is needed.

```bash
git clone https://github.com/camster91/family-planner.git
cd family-planner
nvm use                      # or install a supported Node version
npm ci
npm run dev                  # migrates + seeds local D1 on first run, then http://localhost:3000
```

Sign in as `parent.a@example.test` with the fake fixture password in [docs/testing/TEST_DATA.md](docs/testing/TEST_DATA.md). The full walkthrough, the Windows path note and the remaining PostgreSQL path (`npm run dev:pg`, needed only for the Jest DB integration tests) are in [SETUP.md](SETUP.md). Mailgun is the current email implementation; provider/sender approval and real verification/reset delivery remain gates (#103). Calendar OAuth, AI capture, analytics and weather have separate configuration and consent requirements. See [transactional email](docs/runbooks/TRANSACTIONAL_EMAIL.md) and [calendar sync](docs/runbooks/CALENDAR_SYNC.md); configuration alone is not production acceptance.

All seven Hermes cron jobs remain paused. Do not enable notification schedules or replacement jobs without explicit owner approval.

## Scripts

```bash
npm run dev            # dev server on local D1 + R2 (same as dev:d1)
npm run dev:pg         # old dev server on PostgreSQL (being retired)
npm run build          # production build
npm run start          # serve the production build
npm run lint           # ESLint
npm run typecheck      # tsc --noEmit
npm run validate       # typecheck + prisma validate
npm run fixtures:seed  # deterministic test households (guarded)
```

## Testing

```bash
npx prisma generate    # once after a clean install
npm test               # Jest unit and contract tests
npm run test:e2e       # Playwright end-to-end, accessibility and visual tests
npm run verify:app     # generate, typecheck, lint, test, build and dependency audit
```

Pull-request CI includes `Build & Test` and Playwright end-to-end tests across phone, tablet, desktop and fridge viewports. Use [CI_AND_RELEASE.md](docs/engineering/CI_AND_RELEASE.md) for the actual gates and [E2E.md](docs/testing/E2E.md) for database/browser setup. Android additionally needs the commands and hardware evidence in [ANDROID.md](docs/architecture/ANDROID.md). A green web build does not prove live email, recovery, device behavior or family isolation.

## Project structure

```
src/
  app/               App Router pages and REST API routes
  components/        UI primitives, dashboard features, layout
  lib/               Auth, Prisma client, feature flags, domain logic, fixtures
  i18n/              Messages (English, Spanish)
  middleware.ts      Session gate for the dashboard
prisma/              Data model
database/            Idempotent per-feature SQL migrations
scripts/             Migration runner, fixtures and tooling
e2e/                 Playwright specs and visual baselines
android/             Capacitor Android project
docs/                Product, architecture and engineering docs
```

## Deployment

Production runs on Cloudflare Workers with D1 and private R2 at `https://herewoven.com`. Installed Android clients keep `family.ashbi.ca`, which a stateless alias Worker serves. Releases use an immutable Cloudflare CI artifact; current versions and acceptance evidence are tracked in [#604](https://github.com/camster91/family-planner/issues/604). A passing build or a merge is not deployment approval, and changes to deployment policy or infrastructure require owner approval.

See [Cloudflare runtime](docs/architecture/CLOUDFLARE_RUNTIME.md). The earlier Coolify/VPS route and its Docker image were removed on 2026-12-07. `docker-compose.yml` only runs the PostgreSQL used by the Jest DB integration tests and `npm run dev:pg`.

## License

[MIT](LICENSE)
