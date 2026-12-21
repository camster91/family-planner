# Kids' paid jobs, payday and jars

Status: source authored on branch `feat/kids-allowance` (2026-12-20). Not merged,
not deployed. Behind the household `allowance` feature (default off); paid jobs
also need `chores` (default on), because approval is the existing chore check.

## What it is

- **Family jobs**: unpaid and expected. Every chore that is not a paid job,
  including every chore that existed before this change.
- **Paid jobs**: a posted job for one kid with a price from the **one shared
  price list**: quick job 25¢, regular job 50¢, big job $1 (cents CAD). The same
  job pays the same for every kid.
- **No caps.** There is no weekly cap, cap field, cap setting, board closing or
  progress-to-cap display. "Earned this week" is a plain running total of
  approved earnings. The only stop is the board running out of jobs.

## Flow

1. A parent posts paid jobs to a kid (one at a time, or a starter set).
2. The kid (or a parent) marks it done → status `completed` ("Done. A parent
   will check it.").
3. A parent checks it with the existing chore check (`POST /api/chores/verify`),
   from the allowance page or the chores page "To check" list:
   - **Approve** → `verified`. Only approved paid jobs count as earnings.
   - **Send back** → `reject` (or Undo, `POST /api/chores/uncomplete`) → back to
     `pending`, earns nothing, no partial pay. The kid sees "Have another go".
4. **Payday**: the parent sees each kid's approved, not-yet-paid total and taps
   **Payday done**, splits it across Spend / Save / Share in cents (the parts
   must add up to the total), and records it. One `Payday` row is written and
   those jobs are stamped with its id, so the unpaid total resets to zero.

The payday day is set per household (default Sunday). It only defines the
earning week (the day after payday through payday) for "Earned this week";
nothing is scheduled and there is no cron job.

## Data model (migration `0031_kids_paid_jobs.sql`)

| Change | Meaning |
|---|---|
| `Chore.kind` | `'family'` (default) or `'paid'`. |
| `Chore.price_cents` | Paid job price; NULL/0 for family jobs. |
| `Chore.payday_id` | Set when the job is paid out. |
| `Payday` table | `kid_id`, `total_cents`, `spend_cents`, `save_cents`, `share_cents`, `paid_by`, `paid_at`. SQL CHECK: the three parts add up to the total. |
| `Family.payday_weekday` | 0 = Sunday … 6 = Saturday, default 0. |

SQL triggers keep a paid job priced and a family job unpriced, freeze kind and
price once a job is approved, and only let an approved paid job be paid out.

**Jars**: the canonical storage is the `Payday` rows. A kid's Spend jar balance
is the sum of `spend_cents` over their paydays (same for Save and Share). There
is no separate balance column to drift. Taking money out of a jar is not built
yet (see "Open items").

## Starter sets

Two age-band sets ship in `src/lib/paid-jobs.ts`. No real child's name is in
product code. A parent applies a set to any kid account; each job becomes an
ordinary paid job that can be renamed, repriced (to another list price) or
removed. Applying a set twice never doubles the board: a job the kid already
has open is skipped. If the household has already repriced a job with the same
name, the set uses that household price.

- Younger (about 4): Sort laundry bin 25¢, Match socks 25¢, Line up shoes 25¢,
  Feed the cat 25¢, Dusting-mitt a room 50¢, Wipe baseboards 50¢.
- Older (about 7): Fold and put away laundry $1, Vacuum living room $1,
  Bathroom sink and mirror 50¢, Empty small bathroom garbages 50¢, Unload
  kid-safe dishwasher items 50¢, Entryway tidy 50¢.

Same job, same pay: posting a job whose name is already on the household board
at a different price is refused (409 `PRICE_MISMATCH`), and repricing a job
reprices every not-yet-approved copy with that name.

## API

All routes: signed-in session in this household, `allowance` feature on,
`Cache-Control: private, no-store`.

| Route | Who | Contract |
|---|---|---|
| `GET /api/allowance/jobs?tz=<IANA>` | parent: every child/teen; child/teen: only self | `{ role, payday_weekday, week_start, currency, price_list, kids: [{ id, name, avatar_url, jobs, unpaid_cents, earned_this_week_cents, jars, last_payday }] }`. 400 bad `tz`. |
| `POST /api/allowance/jobs` | parent | `{ kid_id, template }` (`younger` or `older`) or `{ kid_id, jobs: [{ title, price_cents }] }` (≤20). 201 `{ created, skipped }`. 400 `KID_NOT_FOUND` (not a child/teen in this household), 409 `PRICE_MISMATCH`. Idempotency-Key supported. |
| `PATCH /api/allowance/jobs/[id]` | parent | `{ title?, price_cents? }`; list prices only. 404 other household, 409 `JOB_ALREADY_APPROVED`. |
| `DELETE /api/allowance/jobs/[id]` | parent | Removes a not-yet-approved paid job. 404 / 409 as above. |
| `POST /api/allowance/payday` | parent | `{ kid_id, total_cents, spend_cents, save_cents, share_cents }`. 400 `SPLIT_MISMATCH`, 409 `TOTAL_CHANGED` (with current `unpaid_cents`), 409 `NOTHING_TO_PAY`, 400 `KID_NOT_FOUND`. 201 `{ payday }`. Idempotency-Key supported. Atomic. |
| `PATCH /api/allowance/payday` | parent | `{ payday_weekday: 0..6 }`. |

Teens and children get 403 on every write. Another household's parent gets
`KID_NOT_FOUND` or 404 and nothing changes (tests:
`src/app/api/allowance/__tests__/paid-jobs.d1.test.ts`).

## Screens

`/dashboard/allowance` (already on the kid allowlist). The existing money
ledger stays unchanged below the new panel.

- **Kid**: "My paid jobs" with prices and a plain status in words, "I did it" /
  "Undo", "Earned this week", "Waiting for payday", and the three jars.
- **Parent**: payday day picker; per kid: waiting-for-payday and this-week
  totals, **Payday done** (split dialog with a live "Left to split"), jar
  balances, "To check" (Approve / Send back), the job board (change price,
  remove), "Add a job" (name + size), starter sets.

Targets are at least 44px; status is always written in words, never colour
alone; copy is in English and Spanish (`src/i18n/paid-jobs.ts`).

## Open items

- Paid jobs are for kid **accounts** (`User` role child/teen). Standalone kid
  profiles without an account (`HouseholdMember` only) cannot hold paid jobs yet.
- No way to take money out of a jar (spending from Spend, giving from Share).
  Needs a small jar-withdrawal record; the jar sums would subtract it.
- Paid jobs are one-off (`frequency = 'once'`). If a parent changes a paid job to
  repeat on the chores page, generated copies are family jobs (unpaid).
- Paydays are not yet in the personal data export (`GET /api/users/export`).
- The chores page and kid home show paid jobs as ordinary chores, without the price.
- A parent can still delete an approved-but-unpaid paid job from the chores
  page (the generic chore delete), which removes it from the unpaid total.
