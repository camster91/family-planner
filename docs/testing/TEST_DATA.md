# Test Data & Seed Contract

The repository needs deterministic, synthetic fixtures so agents can build/test without private family data.

## Required households
Create at least two clearly fake households (`fixture-family-a`, `fixture-family-b`) with stable synthetic identities.

Each should include:
- one parent;
- one teen;
- one child;
- optional paired shared device fixture;
- calendar events across today/tomorrow/week and DST/timezone edges;
- pending/completed/verified chores;
- rewards;
- grocery/list data;
- meal/recipe data using the canonical models decided in #149 (ADR-0007, accepted: `FamilyMeal` + `Recipe`/`Ingredient`/`RecipeIngredient`; groceries on `List`/`ListItem`), plus legacy `MealPlan`/`ShoppingList` rows for the backfill rehearsal (`docs/architecture/MEALS_AND_GROCERIES.md` §6);
- inventory/use-soon data once implemented;
- empty-state variants.

## Security fixtures
Include stable foreign IDs so tests can deliberately attempt family A -> family B reads/writes and relationship injection.

## UX fixtures
Provide deterministic scenarios such as:
- empty new household;
- busy school/work morning;
- evening dinner/use-soon/grocery state;
- long names/titles/translated strings;
- offline/pending/conflict UI mock data;
- parent-only content that must never appear in shared-device fixtures.

## Rules
- Never seed real names, emails, addresses, medications, messages or other private data from production.
- Fixture IDs/data should be repeatable enough for snapshots/E2E.
- Seed command should be safe for a dedicated development/test DB and refuse obvious production environments.
- Re-running should be idempotent or reset only a clearly fixture-owned dataset.
- Avoid using `prisma db push` as a hidden production migration strategy.

## Implemented commands (#154)

PostgreSQL is retired, so `fixtures:seed`, `fixtures:reset`, `scripts/fixtures.mjs`
and `src/lib/fixtures/seed.ts` are gone. The fixture households are seeded into
local D1 only:

```bash
npm run dev            # seeds local D1 on first run (anchored to today), then starts the app
npm run dev -- --reseed --anchor 2026-01-05T12:00:00Z   # refresh the rows at a fixed anchor
npm run dev:d1:reset   # wipe local D1/R2 state, migrate and reseed (no server)
```

`scripts/cloudflare/local-dev.mjs` turns `buildFixtureDataset` into SQL upserts
by id and runs them with `wrangler d1 execute --local`. It needs no
`DATABASE_URL` or `FIXTURES_ALLOW` because it only writes the local Wrangler
state under `.wrangler/local-dev/`; it never runs with `--remote`. It fails
loudly if a fixture column is missing in the D1 schema. See `SETUP.md`.

The E2E server (`e2e/support/serve.mjs`) wipes its own local D1/R2 state under
`.wrangler/e2e`, applies the migrations and seeds the same households on every
start (at `E2E_SERVER_NOW` when set). See `E2E.md`.

The anchor moves the whole dataset. `buildFixtureDataset` derives every
timestamp from the anchor, never from the wall clock, so the same anchor
always produces the same rows (screenshots/snapshots stay deterministic).

Code:
- `src/lib/fixtures/dataset.ts`: ids, emails, fake password, `buildFixtureDataset(anchor)`.
- `src/lib/fixtures/guard.ts`: `evaluateFixtureTarget(env)` / `assertFixtureTargetAllowed(env)` (pure, unit tested; still used by the capacity runner in `src/lib/capacity/`).
- `src/lib/fixtures/index.ts`: import from `@/lib/fixtures` in tests.

The Postgres target guard, seed/reset ownership rules and CI seed-twice check
below are history. They applied to the removed `fixtures:seed` command.

### Target guard (Postgres seed, retired)

`guard.ts` still holds these rules for the capacity runner; the CLI that applied them is gone.

The CLI refuses, before it opens a connection, unless **all** of these hold:
1. `FIXTURES_ALLOW` is exactly `1`.
2. `NODE_ENV` is not `production`. The production image and `docker-compose.yml` set `NODE_ENV=production`, so a command run inside the production container is refused.
3. `DATABASE_URL` is a `postgres://` / `postgresql://` URL with a host and a database name and no `host=` query override.
4. Neither host nor database name contains `ashbi` or `prod` (so `family.ashbi.ca` and `*prod*` names are refused).
5. The host is loopback (`localhost`, `127.x.x.x`, `::1`), **or** a single-label docker service name (`postgres`, `db`, ...) **and** the database name has a test/dev token (`test`, `tests`, `dev`, `development`, `ci`, `e2e`, `fixture`, `fixtures`, `scratch`, split on non-alphanumerics). Remote FQDNs and non-loopback IPs are always refused.

Rule 5 is stricter than "a docker service name is fine" because production uses host `postgres` with database `family_planner`. A compose-based dev database must therefore be named something like `family_planner_dev`.

### Ownership, idempotency and reset (Postgres seed, retired)

The `fx_` id prefix still marks every fixture row. The rest of this section described the removed Postgres seed.

- Every fixture row id starts with `fx_` (for example `fx_family_a`, `fx_user_a_parent`). Invite codes are `fxinvite*` (lowercase, no dashes: the canonical stored form, so they can be typed to join).
- **Seed** upserts every dataset row by id, restores anything a test changed (titles, statuses, the password), and prunes stale `fx_` rows from an older dataset version inside fixture families. It never updates or deletes a non-`fx_` row, except that a non-`fx_` chore occurrence on the same `(recurrence_id, due_date)` as a fixture series occurrence is replaced. Passwords are only rehashed when the stored hash no longer verifies, so a second run leaves the rows byte-identical.
- Before writing anything, seed refuses when a non-fixture user already has a fixture email or a non-fixture family has a fixture invite code.
- **Reset** deletes `fx_` families and `fx_` users. Household rows inside those families, including rows the app (or the ADR-0007 backfill) created during tests, go with them via `ON DELETE CASCADE`. Before deleting anything, reset refuses if a non-fixture user belongs to a fixture family, or if chores, events, lists, list items, rewards, meals, recipes, meal plans, shopping lists or import jobs in a non-fixture family reference a fixture user.
- The ownership test is done in code (`isFixtureId`), not with SQL `LIKE 'fx_%'`: `_` is a LIKE wildcard, and Prisma's `startsWith` does not escape it.
- CI (`.github/workflows/release.yml`, Build & Test job) seeds twice against the job's disposable Postgres after migrations, runs the DB integration test (`src/lib/fixtures/__tests__/fixtures.integration.test.ts` checks for byte-identical rows, drift repair, refusals and a scoped reset), then resets.

### Accounts
Shared password for every fixture account: **`Fixture-Only-Passw0rd!`** (`FIXTURE_PASSWORD`). **It is FAKE and public in this repository. Use it only on local/test databases.** It is stored as a bcrypt hash made with `hashPassword` from `src/lib/auth.ts`.

| Household | Id | Role | Age | Name | Email |
|---|---|---|---|---|---|
| Family A (busy) `fx_family_a` | `fx_user_a_parent` | parent | – | Avery Fixture-A | parent.a@example.test |
| | `fx_user_a_teen` | teen | 15 | Taylor Fixture-A | teen.a@example.test |
| | `fx_user_a_child` | child | 8 | Casey Fixture-A | child.a@example.test |
| | `fx_user_a_child_longname` | child | 10 | Maximiliana-Josephine Featherstonehaugh-Worthington | child.longname.a@example.test |
| Family B (sparse) `fx_family_b` | `fx_user_b_parent` | parent | – | Blair Fixture-B | parent.b@example.test |
| | `fx_user_b_teen` | teen | 14 | Jordan Fixture-B | teen.b@example.test |
| | `fx_user_b_child` | child | 7 | Riley Fixture-B | child.b@example.test |
| Empty household `fx_family_empty` | `fx_user_empty_parent` | parent | – | Emery Fixture-Empty | parent.empty@example.test |

Roles come from `User.role` (`parent` / `teen` / `child`) plus `User.age`. All accounts have `email_verified = true`.

### Feature flags
Every fixture household stores `features = {"gamification": true}` (`FIXTURE_FEATURES` in `src/lib/fixtures/dataset.ts`); every other flag reads as its default. Fixtures model households that existed before #248, which keep Points & streaks on, so the existing dashboard visual baselines (family row "N XP") are unchanged. The seed rewrites the blob on every run, so a test that toggles a flag is reset. A test that needs the new-household state (Points & streaks off) turns it off itself; `e2e/gamification.spec.ts` does, and restores `FIXTURE_FEATURES` afterwards.

### Scenarios
- **Busy (Family A):** 14 events: today (school drop-off, stand-up, dentist, practice, long title), tomorrow, one crossing midnight UTC, a task event, a weekly RRULE event, a multi-day event, next week and yesterday. 11 chores covering every status (`pending`, `in_progress`, `completed`, `verified`, `overdue`), including one weekly recurring series (template `fx_chore_a_weekly_tpl` plus 3 occurrences, following the #184 `recurrence_id` / `is_template` model). 4 rewards (available, claimed, redeemed, inactive). 4 to-do lists (8-item list with 3 checked, a short list, a long-text list, an empty list). One `type: 'grocery'` list (see below).
- **Sparse (Family B):** one each of event, chore (teen), reward, to-do list and list item, plus one small `type: 'shopping'` list (see below). B's child has no chores (empty per-user state). These exist so negative tests have real foreign ids.
- **Empty household (`fx_family_empty`):** one parent and no data, for new-household empty states.
- **Long text:** `FIXTURE_LONG_TEXT` (long user name, event title, chore title, list item, grocery item, and a description with accented characters).

### Grocery / shopping lists
These use the existing `List` / `ListItem` model. The capture flow creates lists with `type: 'grocery'`; the dashboard Shopping card (`src/lib/shopping-snapshot.ts`) reads unchecked items from `grocery` and `shopping` lists, oldest `created_at` first, and shows at most 5 plus an "N more to buy" row. Grocery items have distinct, ascending `created_at` so that order is stable.

| Household | List id | Type | Name | Items (in card order) |
|---|---|---|---|---|
| Family A | `fx_list_a_grocery` (`FIXTURE_IDS.familyA.groceryList`) | `grocery` | Groceries | `fx_item_a_grocery_1` Milk (quantity 2, renders "Milk × 2"); `_2` long-text sourdough loaf (`FIXTURE_LONG_TEXT.groceryItem`); `_3` Bananas; `_4` Coffee beans (**checked**); `_5` Eggs (dozen); `_6` Cheddar cheese; `_7` Olive oil (**checked**); `_8` Dish soap |
| Family B | `fx_list_b_shopping` (`FIXTURE_IDS.familyB.shoppingList`) | `shopping` | Family B shopping | `fx_item_b_shopping_1` Printer ink (Family B); `fx_item_b_shopping_2` Light bulbs (Family B) (**checked**) |

Family A has 6 open items, so its card shows the first 5 and "1 more to buy" (Dish soap is the hidden one). Family B's card shows its single open item and no overflow row. Family B item texts are unique to Family B so leak checks can search for them.

### Meals, recipes and the ADR-0007 backfill rehearsal (#250)
Ids are exported as `FIXTURE_LEGACY_MEAL_IDS`. Every row is dated eight weeks before the anchor (`legacyDay(n)` = anchor day - 56 + n days), so no week view, fridge board or dashboard card shown by the E2E baselines includes it. Lists are still only `todo`, `grocery` and `shopping` (the `meal_plan` list type is retired by ADR-0007).

| Household | Canonical rows | Legacy (import-generation) rows | Expected backfill result |
|---|---|---|---|
| Family A | `Recipe` x3 (`fx_recipe_a_lasagna` "Veggie lasagna", `fx_recipe_a_tomato_soup`, `fx_recipe_a_stir_fry`), `Ingredient` x3 (Tomatoes, Lasagna sheets, Tofu), `RecipeIngredient` x4; `FamilyMeal` `fx_meal_a_legacy_lasagna` (dinner, day 0, name "  veggie Lasagna ") and `fx_meal_a_legacy_pizza` (dinner, day 1, "Takeout pizza") | `MealPlan` `fx_mealplan_a_legacy` with 4 entries: day 0 dinner lasagna (same-name collision), day 1 "Dinner" soup (different-name collision), day 2 lunch stir-fry (no collision), day 3 "Brunch"; `ShoppingList` `fx_shoplist_a_legacy` with "Lasagna sheets" (checked) and " tomatoes " (`recipe_id` = soup). Creator injection: `MealPlan` `fx_mealplan_a_foreign_creator` (one day-4 dinner entry) and `ShoppingList` `fx_shoplist_a_foreign_creator` (one item, "Rice"), both `created_by` = `fx_user_b_parent` | `FamilyMeal` 3 created + 1 linked (recipe set on `fx_meal_a_legacy_lasagna`) + 1 skipped (Brunch, archived); `MealPlan` 2 archived; `List` 2 + `ListItem` 3 created, ingredient ids matched; 3 creators remapped to `fx_user_a_parent` (never the Family B id) |
| Family B | none | `MealPlan` `fx_mealplan_b_legacy` with one entry pointing at a Family A recipe; `ShoppingList` `fx_shoplist_b_legacy` with "Paper towels (Family B)" (`recipe_id` = a Family A recipe) and an item whose name is only spaces | entry skipped (`foreign_recipe`, archived); `List` 1 + `ListItem` 1 created with `recipe_id` nulled and reported; empty-name item skipped (archived) |

The two Family B foreign recipe references and the two Family A rows created by a Family B user are the only deliberate cross-household rows in the dataset (asserted in `dataset.test.ts`). A re-seed resets `FamilyMeal.recipe_id` to null, undoing a backfill link. Reset removes rows the backfill created in fixture families through the family cascade. The backfill, its rehearsal test and its runbook (`docs/runbooks/MEALS_GROCERIES_BACKFILL.md`) are retired with PostgreSQL; the legacy rows stay in the dataset.

### Cross-family ids for negative tests
`FIXTURE_CROSS_FAMILY.aToB` / `.bToA` give `{ actor, foreign }` id sets (`family`, `parent`, `teen`, `child`, `event`, `chore`, `list`, `listItem`, `reward`). Example:
```ts
import { FIXTURE_CROSS_FAMILY, FIXTURE_EMAILS, FIXTURE_PASSWORD } from '@/lib/fixtures'
const { actor, foreign } = FIXTURE_CROSS_FAMILY.aToB
// sign in as FIXTURE_EMAILS.familyA.parent, then GET /api/chores/${foreign.chore} -> expect 404/403
```

### Not yet covered (deferred)
- **Shared-device (tablet) fixtures:** not seeded. The schema exists (#240); `e2e/device.spec.ts` (#241) pairs tablets per test through the real pairing flow and deletes them afterwards.
- Inventory/use-soon, offline/pending/conflict mock data, and DST-specific event edges beyond the midnight-UTC crossing. Use `FIXTURES_ANCHOR_DATE` near a DST change if you need that today.
- Tables without a foreign key to `Family` are not swept by reset. Rows the app writes there for fixture users could be left orphaned; none are seeded.

## Acceptance for seed implementation
- two-household isolation fixtures exist;
- one command creates/reconciles fixtures;
- command refuses production-like target;
- E2E can authenticate/use fixtures without manual DB edits;
- visual snapshots are deterministic;
- no production data dependency.