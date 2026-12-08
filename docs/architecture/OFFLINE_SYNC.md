# Offline & Sync Contract

Family Planner should remain useful during short home-network outages without creating duplicate or conflicting household state.

> PostgreSQL was retired on 2026-12-08; dated notes below that mention Postgres, migrate.js or PG suites are history. Schema now lives in `database/cloudflare/`.

## MVP read behaviour

Personal inventory (#125, source candidate 2026-10-19) keeps its last successful
read and unresolved intake/change requests in component memory only. Refreshes
are bounded and original-person/household bound; a known access change conceals
the cache and suspends forms without rewriting pending intents. Suspended forms
keep those intents only while mounted. Owner/role remount, page reload, browser
close and native process death discard them. Nothing is stored in localStorage,
IndexedDB or a native queue by this slice. Existing low-risk queue actions below
do not authorize inventory creates, consumption, edits, deletion or Undo.
Durable recovery must reconcile original intent with current server receipts and
fresh authorization before exposing any queued/native inventory capability;
#135/#473 acceptance remains open. No lifecycle or offline QA has been run.

The 2026-10-20 [inventory recovery foundation](INVENTORY_RECOVERY.md) adds a
separate exact online-request journal and optional server owner proof. It is
off by default with gated manual/capture/stock UI wiring now authored. It reuses
generic owned-record retirement and preserves read/review/local dismissal while
new stock writing is paused. The offline action allowlist is unchanged. Browser
review, real storage/lifecycle and restart acceptance remain unverified until the
consolidated QA pass; source integration alone does not prove working recovery.

Shared-device snapshot behavior is implemented in `device-board-cache.ts` and `use-device-board-snapshot.ts`: see [`SHARED_DEVICE.md`](SHARED_DEVICE.md) §8 for exact allowlist, 24-hour display bound, read-only restoration, revocation and application-shell/native limits. This does not extend the mutation allowlist or establish physical Android acceptance.

Cache only allowlisted shared-surface data needed for a recent dashboard/detail view. Show the user when data is cached/stale and when it was last synced.

## Offline mutation allowlist

2026-10-20 restock extension: adopted personal inventory journals may retain
exact pending online replacement-add requests using kind `restock`. This does
not add an offline queue action: target/source/duplicate review and every send
still require current authority and an explicit user action. Canonical recovered
review binds the original list and receipt; newer kinds must remain held by old
readers. Restock Undo has open-sheet unknown recovery/manual acknowledgement,
not persisted automatic replay. All lifecycle/rollback acceptance is deferred.
Only explicitly reviewed, low-risk actions may queue offline. Initial candidates:
- grocery check/uncheck;
- grocery quick add;
- other non-destructive quick actions approved by their domain issue.

Do not queue destructive deletion, parent verification/reward approval, security/account changes, sensitive finance/medical actions or other operations requiring fresh server authorization.

**Implemented allowlist (#162/#135):** personal `list-item.set-checked`, shared-tablet
`device.list-item.set-checked`, shared-tablet `device.list-item.add`, personal
`list-item.grocery-add` (submitted grocery quick adds) and personal `chore.complete` (kid home
"mark done", see below). Generic list creation and other candidates
are not queueable. The allowlist is code
(`QUEUEABLE_ACTIONS` in `src/lib/offline-queue.ts`): each entry fixes method, path, parser,
namespace and action version, so the queue never replays an arbitrary request. Never queueable:
deletes, finance (budget, transactions, allowance), chore verification/reward approval,
account/auth/password/PIN, pairing/elevation, invites, exports and medical records.

### `chore.complete` (kid home offline "mark done", owner approval 2026-12)

- **Payload (stored):** `{ choreId, assignedTo, completionEpoch }` only: the chore id and what
  the child saw (the chore's `assigned_to` and `preparation_epoch`). No title or photo.
- **Wire:** `POST /api/chores/complete` with `Idempotency-Key` (the operation id) and body
  `{ choreId, expected: { assignedTo, completionEpoch } }`. Person namespace only; one-way
  (Undo is never queued). Target `chore:<id>`, so a repeat tap replaces the earlier intent.
- **Retries:** the receipt (action `chore.complete`, user scope, 7 days) is checked before
  anything else. A retry after a lost response replays the first answer
  (`Idempotency-Replayed: true`) and never completes or adds an activity twice. D1 writes the receipt in the same native batch as the
  completion. Completion
  never awards XP (only a parent's check does), so there is nothing to double-award.
- **Conflicts (all final for the queue, never retried):** reassigned since the tap → 409
  `CHORE_REASSIGNED`; completion state moved and the chore is open again (done then undone, or
  sent back by a parent) → 409 `CHORE_CHANGED_SINCE_QUEUED`; deleted → 404; another household →
  403; key reused for a different body → 422. If someone else already completed it, the tick is
  satisfied: 200 `alreadyCompleted`. Refusals store no receipt. A parent edit of the chore's
  reference photo also moves the epoch; that refusal is conservative and one tap fixes it.
- **UI:** offline (or when the direct request drops) the kid home queues the tick and the row
  says "Saved, will sync". A synced replay refreshes; a refused or failed one is discarded, the
  chore comes back and a short toast says why. Undo before it syncs drops the saved tick. The
  kid home opens the person queue on mount (like the grocery list) so its owner is confirmed
  while online. Code: `src/components/dashboard/use-chore-completion-sync.ts`.
- **Tests:** `src/lib/__tests__/offline-queue.test.ts` (entry), `src/app/api/chores/__tests__/complete-offline-replay.test.ts`
  (two-household in-memory harness), `scripts/cloudflare/fixtures/chore-state.ts` (D1 smoke),
  `src/components/dashboard/__tests__/KidHome-offline.test.tsx` (UI states),
  `e2e/kid-offline-chore.spec.ts`.

Personal create server prerequisite (#135): `POST /api/lists/items/create` accepts an optional
`Idempotency-Key` with action `list-item.add`. Its item and completed response are atomic, so
lost responses, overlapping lock takeovers and subsequent item deletion cannot duplicate/resurrect
the original add within record retention. Current session, feature and list ownership checks still
precede replay; no-key clients retain their existing behaviour. This is a backend prerequisite, not
permission to persist generic list notes or an implementation of the personal offline queue.

The device create carries exactly `{ listId, content, actingMemberId }`: a validated canonical list id,
trimmed grocery text of 1–200 characters and unverified member-attribution id. Quantity remains 1;
notes, price, ingredient references, actor names, credentials and arbitrary metadata are excluded.
The existing device route re-checks live device/household/list/member authorization, feature and write
switches on every send. Restored read-cache boards still grant no write permission. The local create
is visible as unconfirmed until the server answers; a failed/conflicted add stays visible with Retry
or Remove, and an in-flight add cannot be discarded. Missing lists refresh choices without removing
the tablet. Removing local intent does not delete a server row; the UI says to check the list before
adding again because a lost response may have followed a committed write.

Each explicit add has a unique operation target. Identical text submitted twice is two deliberate
intents; automatic/manual retries and restart keep the original body, actor and idempotency key.
Create retries never renew the original creation timestamp or replace a rejected reused key. Once
expired (24 hours), check the canonical list and remove the queued add; do not restart its replay
window. The existing 50-operation, bounded-backoff/eight-attempt and seven-day failed/conflict
cleanup limits apply. Device revocation/sign-out of the paired identity purges the reserved queue;
a late initial storage read cannot rehydrate an abandoned queue. Queue text is operational household
shared data, not telemetry; local diagnostic reports continue to exclude payloads and identifiers.

Browser proof covers submitted offline creation, API-only page restart, flapping, committed-response
loss and the original same-key dedupe. This is not fully offline shell loading, physical Android
WebView/process restart or fleet convergence acceptance.

Personal `list-item.grocery-add` v1 fixes POST `/api/lists/items/grocery-add` and carries only
`{ listId, content }` (canonical id, trimmed text of 1–500 characters). It persists only explicitly
submitted grocery/shopping text, never generic list notes, unsubmitted drafts, quantity, price,
attribution names, credentials or extra fields. The strict new route requires a key, current person
session, lists feature, household ownership and current grocery/shopping type before replay, and
rechecks type inside the D1 batch that writes the item (read witness, retried on conflict). Quantity is 1 and attribution is the signed-in
person. Item and replay response commit atomically through the same canonical writer as the generic
and tablet routes. Device identity cannot authenticate this route.

The Lists grocery detail shows pending/syncing/failed/conflict submitted adds separately from
confirmed items, with Retry/Remove recovery and no actions during an in-flight send. Confirmation
refreshes canonical server props; it never inserts an old replay response, which could describe a
since-deleted item. If the list disappears or changes type, the loaded route and its missing-list
page still expose recovery after a reload without allowing a new grocery add. Removing local
intent never deletes a server item. Unavailable storage is explicitly memory-only and triggers the
common durability warning; a full queue keeps the unsent text. Person sign-out/login/terminal401
purges submitted adds with the existing personal namespace. The immutable key/body/24-hour creation
window, 50-operation cap and seven-day failure cleanup apply to both create actions. Expired or
reused-key creates cannot be retried as a new intent.

Browser proof for the personal queue (`e2e/sync.spec.ts`, phone and fridge projects) covers
submitted offline text, API-only restart, flapping, committed-response loss with same-key replay,
failed retry, deleted-list recovery after reload and sign-out purge with no server add. A paired
browser tablet receives the updated canonical shopping count/version through its normal bounded
version timer without reloading; the board deliberately shows only the oldest five rows, so this
is count/version propagation evidence, not every-item visibility or all collaborative-edit convergence.
The queue/component tests cover memory-only warnings, limits, late persistence, namespace isolation
and immutable expired/reused keys; D1 tests (`src/app/api/lists/__tests__/create-idempotency.d1.test.ts`) prove strict-route
concurrency and that a list changed away from grocery refuses the strict add. Local captures include pending, failed, missing-list and confirmed states.

Compatibility/rollback: the new route is additive, with no schema change, and old generic create
clients retain their existing behavior. Existing v1 tick/device queue envelopes are unchanged.
Older browser bundles do not understand `list-item.grocery-add` and drop it under the existing
unknown-action policy; do not roll back a client with pending personal adds without first confirming
or locally removing them. Removing only the new route leaves adds visibly failed/recoverable rather
than converting them into generic writes. Fully offline shell loading and native process-death,
lifecycle/orientation, multi-device clock conflict and fleet acceptance remain separate #135 gates.

Food inventory (#263, #158/#121) does not change the allowlist: create, edit, delete, "Used it", "Throw away" and Undo
are online writes with an optional `Idempotency-Key` (a retry never duplicates an adjustment). Offline, the page keeps
the list it loaded and says when it was loaded ("Showing what was loaded at 10:42. Changes need a connection; …"; the
app-wide banner says it is offline), and refuses a write with "You're offline. Connect to the internet to change the
inventory." instead of queueing it.

Store sections (#273) do not change the allowlist: grouping by section runs on the client from the rows and
overrides delivered with the list page, so a queued tick re-renders in its section offline. "Move to…" and the
per-list sorting switch are online writes; the page says a move needs a connection instead of queueing it.

Account and household deletion (D-3, `product/ACCOUNT_DELETION.md`) is never queued: it needs the current password
at the moment it runs. The dialog sends an `Idempotency-Key` and retries once with the same key after a network
error; nothing is stored for later.

## Mutation envelope
Queued operations should include:
- locally generated idempotency key;
- operation type/version;
- authorized actor/device context identifier;
- target ID/version when applicable;
- payload;
- client-created timestamp for UX only;
- retry count/state.

Server time/version is authoritative for ordering and conflicts.

## User-visible states
`pending` -> `syncing` -> `synced`, with explicit `failed` and `conflict` recovery states. Never pretend pending local state is server-confirmed.

## Retry
Use bounded exponential backoff with jitter and network-awareness. App/WebView restart must not duplicate a mutation. Queue size/age must be bounded.

## Conflict policy
Define by domain, not one global last-write-wins:
- grocery toggle may resolve by server version plus undo;
- quantity/text edits use version checks;
- calendar recurrence changes reconcile server-side;
- deletes require live confirmation/tombstone strategy if offline clients can reference them.

## Realtime
Prefer event/realtime delivery or bounded refresh over aggressive polling. Reconnect should reconcile from server authority before replaying dependent actions.

## Security
Shared-device cache excludes sensitive parent-only data. Device revocation blocks future refresh and should clear protected cached state at next contact. Proposed cache namespace, purge triggers and maximum display age: [`SHARED_DEVICE.md`](SHARED_DEVICE.md) §8 (#157).

## Tests
Cover network loss, flapping, duplicate retry, conflict, process restart, queue corruption/limit, stale tombstone, revoked device, and two devices editing the same grocery/list record.

## Implementation (#162)

Code: `src/lib/offline-queue.ts` (queue, allowlist, storage adapters), `src/lib/offline-queue-browser.ts`
(browser wiring), `src/lib/idempotency-key.ts` (key utility), `src/lib/idempotency.ts` (server helper).
Proof action UI: `src/app/dashboard/lists/[listId]/` (person app, Lists → a list). Server semantics of the
`Idempotency-Key` header: [`API_CONTRACTS.md`](API_CONTRACTS.md) "Idempotency".

### Operation envelope (stored on the client)

`{ id, action, v, target, payload, createdAt, state, attempts, nextAttemptAt, lastError }`

- `id` is the idempotency key (random UUID), generated once when the change is queued and sent with every
  attempt, including after a reload or process restart.
- `v` is the per-action operation version (`list-item.set-checked` is v1). The stored container also has a
  schema version (`QUEUE_SCHEMA_VERSION = 1`). An unfamiliar positive container/action version or action
  pauses the stored container untouched for compatible-client recovery (see below). Malformed supported
  data or duplicate IDs retain the existing drop/report policy. No automatic protocol conversion is performed.
- Tick `payload` holds ids and the desired state only (`{ itemId, checked }`); the parser strips
  everything else. The two explicit grocery-create allowlists above also persist submitted text;
  no other household text is retained.
- `createdAt` is the client clock, used for display and the age limit only. Server receive order decides.
- `lastError` is a machine code (`NETWORK`, `HTTP_503`, `NOT_FOUND`, `FORBIDDEN`, `EXPIRED`, `MAX_ATTEMPTS`, …),
  never server text.

### States

| State | Meaning | UI (per item, text not colour) |
| --- | --- | --- |
| `pending` | Waiting to be sent (offline, or backing off after a retryable failure). | "Waiting to sync"; the checkbox shows the queued state. |
| `syncing` | Being sent now. | "Syncing…" |
| `synced` | Server confirmed. Removed from the queue immediately. | "Synced" for 3 s. |
| `failed` | Not retryable as is (`HTTP_4xx`, `FORBIDDEN`, `IDEMPOTENCY_KEY_REUSED`), too many attempts (`MAX_ATTEMPTS`) or too old (`EXPIRED`). | "Couldn't sync this change" (or a specific reason) with **Retry** and **Discard**. |
| `conflict` | The target changed so the intent no longer applies: `404` (item removed) or a `409` other than in-progress. | "Not synced: this item was removed" with **Retry** and **Discard**. |

Failed and conflicted operations are never dropped silently: they stay (across reloads) until the person
retries or discards them, or the retention below passes. Discard restores the last server-confirmed state.
Tick retry keeps the same key (a lost response is still replayed), except after
`IDEMPOTENCY_KEY_REUSED`, which gets a fresh key. Retrying an `EXPIRED` tick counts as a new intent
and restarts its age. Create actions never renew either key or age; expired/reused-key creates must
be checked against canonical state and removed locally.

A newer change to the same item replaces an older one that is not in flight (latest intent wins); if the older
one is in flight, the newer one waits behind it so the server receives them in order.

### Policy numbers (product policy; change `src/lib/offline-queue.ts` and this table together)

| Policy | Value | Why |
| --- | --- | --- |
| Max queued operations (all states) | 50 (`QUEUE_MAX_OPS`) | A household outage, not a data store. At the limit new changes are refused with a visible message; nothing is evicted. Replacing an item's queued intent is still allowed. |
| Max age of a pending operation | 24 h (`QUEUE_MAX_AGE_MS`) | A tick from yesterday is probably stale. Older pending operations stop sending and become `failed` (`EXPIRED`). |
| Retention of failed/conflict operations | 7 days (`QUEUE_RETENTION_MS`) | Matches the server idempotency retention; an older retry could no longer be de-duplicated. Dropped on load and reported. |
| Backoff | 1 s base, doubling, capped at 60 s, equal jitter (50–100% of the step) | Bounded, avoids thundering herd after a router restart. |
| Max attempts | 8 sends per operation | About 2 minutes of retrying while the network is up but the server is not; then `failed` with Retry. Offline time does not consume attempts (nothing is sent while `navigator.onLine` is false). |
| Server record retention | 7 days | `IdempotencyRecord.expires_at`; pruned opportunistically, no cron. |
| Server in-progress lock | 30 s | After that a duplicate may take over an abandoned request. |

### Retry and drain

- One drain at a time per queue (single flight); concurrent triggers share the running drain.
- Triggers: a new change, page load, the `online` event (operations waiting on backoff are tried now; attempt
  counts are kept, so a flapping network cannot exceed the attempt cap), `visibilitychange` to visible, and the
  backoff timer.
- Operations are sent one at a time in queue order. A network failure stops the drain (the rest would fail too).
- While `navigator.onLine` is false no retry timer is armed at all (not even one already due); the `online`
  event resumes the drain. An outage therefore costs no CPU or battery on an always-on tablet.
- Response handling: 2xx → synced; 401 → terminal, the whole queue is dropped; `409 IDEMPOTENCY_IN_PROGRESS`, 408,
  425, 429 and 5xx → retry with backoff; 404 → conflict; other 409 → conflict; 403, 422 and other 4xx → failed.
- An operation that was `syncing` when the page or app died is `pending` again on the next load and is resent
  with the same key; the server replays the stored result if the first send had landed.

### Conflict rule for the proof action

Tick/untick sends the explicit desired state (`checked: true|false`), never a toggle. Two devices converge
by **last write received by the server wins**. Setting an item to the state it already has is a no-op, so a
duplicate, a replay or a second device making the same change keeps the original `checked_by`/`checked_at`.
The compare-and-write is atomic: on D1 (`updateD1ListItem`, `src/lib/cloudflare/list-write.ts`) the update and
its receipt are one batch that first re-checks the item row it read (read witness) and is planned again on a write
conflict, so each request compares against the committed state and each response is the row exactly as that
request left it (proved on the D1 harness with deliberately contended opposite updates in
`src/lib/__tests__/list-item-update.d1.test.ts`).
A late replay of an old key never re-applies it (the stored response is returned). The known cost: an offline
device that reconnects after another person changed the same item overwrites that change; for a grocery tick
the result is visible on both devices and one tap undoes it. Quantity/text edits will need version checks when
they become queueable.

### Storage, scope and security

- Storage: IndexedDB when available (database `fp-sync`, store `kv`), else localStorage. One key per
  signed-in person: `fp-sync:v1:<userId>:queue`. If the current store later refuses a write (quota, eviction,
  WebView storage error), the whole queue is written to the next store, which becomes current (the failed one
  is cleared best-effort). Every selection scans available stores; distinct nonempty
  snapshots pause loading rather than selecting an arbitrary copy. Identical copies
  can load, and ordinary empty-queue cleanup attempts every candidate.
- Durability is reported, never assumed: when no store accepts a write, `enqueue` returns `durable: false`,
  `isDurable()` is false and the list page shows "Couldn't save changes on this device. Keep this page open
  until they sync, or they will be lost." The list's offline detail then drops its "saved on this device" wording.
  The changes still sync from memory, and the next successful write makes the queue durable again.
- Sign-out (`DashboardNav`) and every visit to `/login` delete the whole `fp-sync:v1:` localStorage namespace and
  the `fp-sync` database, bounded to 1 s so sign-out never hangs. A 401 while draining drops the queue. A
  logged-out or revoked session cannot replay: the server authenticates before it reads any idempotency record.
- Shared device (#274): the queue's device namespace is the reserved `fp-device:v1:queue` key in the `fp-device`
  database, which the §8 purge in [`SHARED_DEVICE.md`](SHARED_DEVICE.md) already deletes. It holds `device.list-item.set-checked` v1 (`{ itemId, checked, actingMemberId }`, sent as
  `PATCH /api/device/lists/items/:id` with the operation id as `Idempotency-Key`, server scope
  `device:<deviceId>`). Each action belongs to one namespace: a person queue refuses and drops device actions, and
  the device queue refuses and drops person actions. Its second action, `device.list-item.add` v1, has the fixed minimal grocery create body and path documented above. The device queue sends through the device client
  (`getDeviceQueue`, `deviceQueueSend`), so an expired access token is refreshed and retried once, and a revoked
  tablet or the kill switch runs the purge (the queue is abandoned: dropped from memory and never written again, even by an operation still in flight, so the deleted `fp-device` storage is not recreated). It is used only when the
  household turned tablet writes on (§9.2). Chore completes from the tablet are not queued: they are sent once
  with a fresh key and rolled back with a message when offline.
- Board tiles (#274): a person's grocery tick on the Today board uses the same person queue as the Lists page. A
  tick the board queued that ends `failed` or `conflict` is discarded and the item is shown again with an error
  toast; failed ticks queued from the Lists page keep their Retry there.
- One tab is assumed to drain at a time. Two tabs of the same person may both send an operation; the shared key
  makes the server apply it once.
- Full offline reload is not supported: a page still needs the network to load. A navigation that fails
  offline now shows the offline page (below) instead of the browser's error page, but that page carries no
  app data and does not drain the queue. The queue survives a reload or restart as long as the page itself
  can load.

### Tests

- `src/lib/__tests__/offline-queue.test.ts`: no timers while offline (Jest fake timers) and resume on
  `online`, durability reporting and store fallback with failing stores, allowlist rejection, payload minimisation, state transitions,
  backoff caps and jitter, max attempts, single flight, per-item ordering, bounds, age expiry and retention,
  versioning and corruption, 401 drop, restart persistence (fake-indexeddb and the localStorage fallback),
  logout clearing and the device purge; the device variant's path, body, namespaces and 401 drop (#274).
- `src/lib/__tests__/device-queue-send.test.ts`: the device sender maps device-client outcomes (#274).
- `src/lib/__tests__/idempotency.test.ts`: replay, 422 key reuse, cross-user and cross-household isolation,
  in-progress 409, lock takeover, error release, expiry, pruning and the body cap.
- `src/app/api/lists/__tests__/idempotency.test.ts`: the route on the two-household harness.
- `src/lib/cloudflare/__tests__/idempotency.d1.test.ts` (D1 harness): concurrent duplicates with one key apply
  the effect exactly once.
- `src/lib/__tests__/list-item-update.d1.test.ts` (D1 harness): contended opposite ticks
  end in the last received state, each response is its real outcome, and same-state ticks keep attribution.
- `e2e/sync.spec.ts`: offline tick → pending → reload → reconnect → synced once; lost response → replay;
  failed with Retry; removed item → conflict with Discard; sign-out drops the queue.

## Offline banner and offline page (O-41)

Cameron approved (O-41) that the whole app says plainly when it is offline. Two pieces, both deliberately
small; neither caches household data.

**Banner.** `OfflineBanner` (`src/components/ui/offline-banner.tsx`) is mounted once in the dashboard layout
(sticky under the top bar) and once in the shared-tablet layout (`/device/*`, sticky at the top). It reads
`useOnline()` (`src/components/ui/use-online.ts`, the `online` / `offline` events) and shows "You're offline.
Some things may not load or save until you're back online." When the connection returns it says "Back online."
for 3 s, then renders nothing (no height, no layout change). The wrapper is a polite live region
(`aria-live="polite"`, not `role="status"`), so each change is announced once. It is never fixed to the bottom,
so it cannot cover the tab bar. Fridge mode (`/dashboard/today?mode=fridge` and the paired tablet board) hides
it through TodayBoard's chrome CSS (`[data-offline-banner]`), because the board already has its own offline
notice with the time the data was loaded.

**One offline message per page.** The banner is the only thing that says "You're offline". A page under it
adds only what is specific to that page, without repeating that the connection is gone:

| Page | Page-specific offline detail (no "You're offline") |
| --- | --- |
| Lists → a list (`data-testid="list-offline-detail"`) | "You can still tick items. Ticks are saved on this device and sync when you reconnect. 3 waiting to sync." (#162 queue; "Ticks sync when you reconnect." when the queue is not durable). Per-item "Waiting to sync" / "Syncing…" and the queue notices are unchanged. |
| Inventory (`inventory-connection`) | "Showing what was loaded at 10:42. Changes need a connection; the list refreshes when you're back online." The error state says "The inventory loads when you're back online." |
| Calendar, Today board in app mode (`SyncNotice` with `appBanner`) | "Showing what was here 3 min ago. The calendar/board refreshes when the connection returns." |

Fridge mode (`/dashboard/today?mode=fridge` and the paired tablet board) hides the banner, so there the board's
own `SyncNotice` keeps the full "You're offline. Showing what was here …" wording. "Can't reach Family Planner
right now" (online but the server does not answer) is not something the banner says, so pages keep it. A message
answering an action the person just tried (for example "You're offline. Moving an item needs a connection." or the
inventory's refused write) still names the reason: it is the reply to that tap, not a second page notice. Rule in
code: `syncNotice(…, { bannerSaysOffline })` in `src/lib/board-sync.ts`.

**Offline page.** `public/sw.js` is a hand-written service worker, scope `/`:

- Install pre-caches exactly `/offline.html`, `/brand/illustrations/houses-banner.webp` and `/favicon.svg` into
  a versioned cache (`fp-offline-v2`), then `skipWaiting()`. Activate deletes older `fp-offline-*` caches only,
  enables navigation preload and `clients.claim()`s.
- Same-origin GET navigations are network first. Only a network failure (fetch rejects) returns the cached
  `/offline.html`; any server response, including 4xx/5xx and redirects, passes through untouched. The three
  pre-cached files are network first with the cache as fallback. Every other request (all `/api/*`, page
  scripts, other origins, non-GET) is not intercepted at all, and nothing is ever written to the cache after
  install, so no API response and no signed-in HTML is stored.
- `public/offline.html` is self-contained (inline Warm Paper tokens for light and dark, following the saved
  `familyPlanner_theme` like `ThemeProvider`, one inline script, the houses illustration). It says "You're
  offline. Family Planner will reload when you're back online." with a "Try again" button. Both the button and
  the `online` event reload the address that failed (it stays in the address bar). If the browser reports
  online but the page still failed, it says "Can't reach Family Planner right now." instead. `/offline` is a
  rewrite to the same file (`next.config.js`).
- Changing `offline.html` or the pre-cache list: bump `CACHE_VERSION` in `public/sw.js`. `/sw.js` is served
  with `Cache-Control: no-cache`. CSP: `worker-src 'self'` (the policy is still report-only).

**Registration** (`ServiceWorkerRegistration` in the root layout, rules in `src/lib/service-worker.ts`): after
the `load` event, production only, on https or on http for localhost (the E2E server). Never in `next dev`.
Never in the Capacitor Android shell: it loads `https://family.ashbi.ca` through Capacitor's own request proxy,
which injects the native bridge into HTML responses and also routes service-worker requests (Capacitor's
`resolveServiceWorkerRequests`), and that combination has not been tested on a device. In the shell the app
instead unregisters any copy of `/sw.js` it finds. Offline cold start of the Android app is therefore unchanged
(follow-up: test the worker in the WebView, then drop the native exclusion).

**Retiring the worker.** Remove `ServiceWorkerRegistration` from the root layout and replace `public/sw.js` with
a worker whose `activate` handler deletes the `fp-offline-*` caches and calls `self.registration.unregister()`.
Browsers re-check `/sw.js` on navigation, so installed copies remove themselves. Do not just delete the file:
an installed worker keeps running until its script check fails repeatedly.

Tests: `src/components/ui/__tests__/offline-banner.test.tsx` (events, timing, live region),
`src/lib/__tests__/board-sync.test.ts` and `src/components/fridge/__tests__/ambient-sync.test.tsx` (app mode leaves
"You're offline" to the banner, fridge mode keeps it), `src/app/dashboard/lists/[listId]/__tests__/offline-detail.test.tsx`,
`src/lib/__tests__/service-worker.test.ts` (when it registers, native unregister),
`src/lib/__tests__/service-worker-script.test.ts` (runs `public/sw.js` in a sandbox: pre-cache list, old-cache
cleanup, network first, offline fallback, server errors passed through, nothing else intercepted) and
`e2e/offline.spec.ts` (banner offline/back online, tab bar not covered, axe; offline navigation shows the page
and reloads the same address when back online). Every other E2E spec runs with service workers blocked
(`playwright.config.ts`).

## Local sync support diagnostics (#135)

`OfflineQueue.diagnostics()` returns a fixed, content-free v1 projection for both person and device
queues: current depth, pending/syncing/failed/conflict counts, storage durability, dropped-on-cleanup count,
actual send attempts and completed-send success/failure/conflict counts. Success, failure and conflict
rates are fractions of **completed sends**, not distinct operations or household retention. A retried
operation can contribute multiple sends. A conflict is also a failure; no completed sends means null
rates, not a fabricated 0% success rate. In-flight attempts are not completed outcomes.

The report includes no identifiers (operation, item, member, household or device), paths, desired item
state, timestamps, response/error text, tokens, payloads or household content. Counters remain only in
memory for this queue instance, are bounded to safe integers and reset on sign-out/auth loss, clear,
abandon or disposal. A response already in flight at reset cannot enter the next counter generation.
Counters and reports are not written to queue storage, sent to an API, logged or uploaded.

Help's **Trouble syncing?** section lets an authenticated parent or teen deliberately view their own
already-loaded person queue and copy the report. Reading it never creates a queue, starts a replay,
reads storage or sends a request. An unloaded queue is explicitly unavailable, rather than reported
as healthy. A failed clipboard copy leaves the selectable report on screen. The shared queue has the
same projection internally, but personal Help never reads another person's queue or the device namespace.
This supports local troubleshooting; it does not establish cross-device/fleet telemetry, persistent
historical rates, consent for transmission, native restart acceptance or the rest of #135/#140.

## Grocery field edits and stale-view recovery (#135 follow-up)

Implementation reference for the bounded online editor: use the existing list row and shared Dialog
patterns; persist no editor draft and add no offline edit action. A fresh canonical `updated_at` is
the edit precondition, checked under the existing item row lock. Every real canonical item update
advances this server version even within the same millisecond or if server wall time moves backward;
a no-op tick leaves it unchanged. New editing requests require this precondition and a stable
idempotency key. Existing generic updates and installed tick clients remain compatible.

The editor changes only name/text and whole-number quantity. Pending writes disable editing and
dismissal. A lost response retains the exact body/key for explicit retry; no premature saved claim.
A stale version blocks saving and offers canonical refresh plus an explicit use-current-values
action, while retaining the draft for comparison. A deleted item cannot be recreated by editing.
Use household authentication/feature permissions and the canonical writer; no new schema/provider.
The version is server data, never a client clock or a caller-controlled new timestamp. This advances
the collaborative-field requirement; native and fleet acceptance still need their own evidence.

## Bounded open-list propagation (#135 follow-up)

The personal grocery detail reuses the established board poller's 25-second visible/online checks,
reconnect/visibility wake-up, in-flight suppression, lost-refresh retry and 15-minute full refresh.
Its additive person-only version route returns one opaque digest derived from canonical list/item
IDs and server versions, never item content. Hash the complete sorted membership/version projection:
count plus maximum timestamp alone misses edits to older rows or equal-count replacements during
clock skew. Ownership and list feature checks precede the read; rate limit per member across lists.

Canonical server-page props carry the same digest. Only a changed digest causes a refresh; pending
checkbox intent remains overlaid by the existing queue, while deleted canonical rows disappear.
An open field editor retains its draft and sees refreshed current values, forcing explicit adoption
before another save. Terminal auth/access/missing-list responses stop future checks and refresh the
canonical page. Temporary failures retain the visible snapshot with the existing stale/offline notice.
No background scheduler, full DTO polling, new cached data, draft persistence or schema is introduced.
Item/list versions cover direct grocery membership/field changes; related recipe/member/section labels
also receive the existing slow full refresh. This is browser convergence, not native restart or fleet proof.

The recovery row above uses a previously rendered item. Generic recovery for a deleted queued item
whose list/content is unknown after a full browser restart remains a separate #135 follow-up; no
new title/list context was added to the persisted checked-action payload in this slice.

### Person tick recovery after restart

The Lists index offers a deliberate review of this signed-in person's saved tick/untick operations,
including those whose rows or lists no longer exist. Opening the review loads the existing queue
and resumes its normal bounded replay. It never guesses which list an unknown item belongs to or
calls it deleted without canonical evidence. Labels show desired state, queued time and send state;
item content, IDs and keys are not displayed or copied. Failed/conflicted ticks can retry through the
existing queue; a confirmed discard removes only that operation. In-flight sends cannot be discarded.
No new payload fields, storage version, endpoint, retry policy or device-queue access is introduced.
This resolves browser access to unknown-row recovery; physical Android process-death remains unverified.


## Unfamiliar stored work: compatible-client recovery (#473)

The queue loader now pauses the entire existing container when it finds a positive unknown container version, action version in its own namespace, or unknown action, including a future container whose envelope no longer has the current `ops` field. It leaves the original stored bytes, keys and bodies untouched. No operation is parsed for display, replayed, aged, retried, discarded or overwritten while paused; new enqueue attempts refuse with `COMPATIBLE_CLIENT_REQUIRED` before creating a key. Known rows in a mixed container also wait, preventing a normal persistence write from erasing unfamiliar rows.

Personal list ticks, grocery adds, pending-tick recovery and shared grocery actions explain that pending changes need a compatible app version, are retained on this device and should not be added again. New grocery draft text stays in the form after refusal. Refreshing/updating into a compatible client is the recovery path; there is no automatic conversion, renewed key or generic request replay. Storage remains in the same per-person/device namespace, with no extra copy or telemetry payload. Sign-out/revocation still explicitly purges that namespace, including unfamiliar work.

Corrupt data, wrong-namespace known actions, bounds and age rules retain their existing refusal/drop behavior when the container is readable by this client. `parseStoredQueue` is still a low-level supported-operation parser; its dropped result must not be used to overwrite an unfamiliar container. The live loader checks compatibility before calling it. Older shipped browser bundles still have the previous drop behavior: this patch cannot retroactively protect them. Do not persist new queue protocols until supported previous clients and real rollback candidates are verified. Synthetic host/browser fixtures do not establish physical-device or previous-binary acceptance.


## Unread saved work: deliberate storage recovery (#473/#480)

A failed initial storage read is unknown saved state, not an empty queue. The
loader pauses enqueue, replay, retry and discard before creating a new operation
key. It leaves saved bytes unchanged. Personal list details, pending-tick review,
grocery adds and shared-device grocery controls offer “Try loading saved changes”
in English and Spanish. New grocery draft text remains in the form after refusal.
The explicit retry is serialized; success reloads original keys and bodies,
checks compatibility, then resumes ordinary bounded replay. Failed retries remain
paused. A recovered future-version container enters compatible-client quarantine
rather than being rewritten or sent.

This differs from a known in-memory queue whose storage write fails: the existing
memory-only warning and replay behavior still apply to that known work. Explicit
sign-out/revocation purge and abandoned/disposed queue guards remain in effect.
No queue protocol, migration, profile action allowlist or native plugin changes.
Synthetic browser fault injection and host tests are not physical process-death
or previous-binary rollback acceptance.

Multiple-store cleanup is conservative: distinct readable snapshots remain
untouched and paused; manual retry never merges them or chooses one by priority.
A failed purge or failed final removal blocks the current adapter until an
intentional purge succeeds. The retry control does not delete uncertain copies.
Without new durable authority metadata, a fresh instance cannot distinguish a
sole stale snapshot left after a failed purge from valid pending work. That
remaining recovery limitation and physical restart/rollback proof stay open in
#473/#480; this slice does not claim complete multi-store recovery.

Storage mutations use an ordered lane shared by the built-in stores for the same
persisted namespace. Replacement queues wait for existing cleanup before reading.
Generation checks fence delayed reads, queued writes, drains and timers around
clear/abandon. Sign-out retires all personal queues before any storage await and
starts namespace cleanup independently; its one-second UI deadline grants no
continued replay authority. A successful fresh device pairing emits the existing
purge event so a same-client lookup cannot reuse the previous device queue.
Custom store wrappers must share their `persistenceLane` when they address the
same storage; independently constructed wrappers cannot infer that identity.

## Personal item edit/tick authority — 2026-10-24 (#134/#135, source only)

Both `/api/lists/items/edit` and `/api/lists/items/update` now supply the existing
shared item writer with a trusted personal transaction-authority callback. It
renews exact current role/session/family and list-feature permission under User
then household locks before the item lock/read/write. The callback is server
code, never a request field. Parent/teen/child item editing remains. The same base
check is extracted from personal create into `person-list-item-authority.ts`;
create/capture retain their existing policy and stronger default-list permission.

Completed keyed personal replay now renews authority before returning its stored
historical result. It does not reapply the old edit/check, validate an old version
against the current row, or recreate a deleted item. These guards do not replace
the queue owner header/action/body/key contract. Metadata edit's initial target
lookup/legacy statuses remain. The effect still uses expectedUpdatedAt and the
existing LIST_ITEM_CHANGED/DUPLICATE_OPEN_ITEM outcomes, monotonic server versions,
absolute checked state and unchanged no-op attribution.

The shared row-lock query is now joined to the list household, so a foreign
item request does not first lock another family's item. The following lookup
retains its existing missing/foreign handling and response policy. Device calls
continue through the same comparison/write implementation without a personal
callback; device-session/acting-member authorization stays in its coordinator.
Their DTO, action namespace, audit and capability/opt-in boundaries are unchanged.

The subsequent local source couples successful personal item edits/ticks with
exact keyed response completion in that same item transaction. Actor/household
locks precede a scoped receipt lock, which precedes the item lock. A completed
200 response with this item ID replays stored JSON before version comparison;
missing or incompatible completed receipts hold without reapplying. Failed receipt
storage throws, requesting rollback of the item change. Outer coordinator completion
already preserves receipts completed by canonical transactions. Unkeyed writes and
device-coordinator behavior are unchanged. No new schema or queue operation.

Best-effort post-commit section-trip tracking is not made transactional; a failure
or crash can still omit that auxiliary record. Stored replay dates remain strings,
so recovery does not record another trip. Metadata edit's pre-coordinator target
lookup still returns existing missing/foreign statuses, including after deletion.
Regression cases cover authority-before-receipt, missing/malformed holds, original
JSON replay, no-op completion and propagated receipt failure; guarded PostgreSQL
source covers stored-result replay after a later edit. All authored/unrun. No
actual PostgreSQL rollback/locking/plan, lifecycle/device or release proof.

## Online note content conflicts — 2026-10-25 (#134/#135, local source)

Compatible online note edits now send optional expected_updated_at to the existing
personal writer. Authority/creator checks and row lock precede comparison; stale
edits return NOTE_CHANGED without applying a field, with a minimal current saved
projection. The sheet retains the draft and offers explicit saved-vs-draft review;
Save requires a choice and rechecks the reviewed version. No automatic overwrite,
merge, queue operation or new permission. Legacy unversioned behavior remains;
this is not offline note support or note-create exactly-once recovery. Timestamp
versions advance monotonically for content writes. Authored cases unrun; actual
locking/convergence/network/native acceptance remains open, no activation/run.

## Mounted note-create uncertainty — 2026-10-25 (#135, local source)

New web note creates use one secure key/exact normalized body bound to the GET
writeContext's account/household. Optional POST expectations refuse context changes
before receipt work, while current authority still renews in the canonical create
transaction. Uncertain responses preserve the original request/draft and permit
only deliberate identical retry; cancelled sheets reopen that intent while their
page stays mounted. Shared request deadlines/body bounds and a24-hour safe retry
window apply. No optimistic note is invented from an uncertain response.

This does not persist across navigation/reload/native restart, add a note queue,
inspect removal after completed receipt or enable background sends. The existing
owned-request journal is not replaced or forked; persistent adoption/recovery and
all actual failure/restart/lifecycle acceptance remain future work. Legacy unbound
API callers retain their old behavior. Source cases authored/adapted only; no run.

## Note receipt presence/removal — 2026-10-25 (#135, local source)

Mounted note-create recovery now inspects its exact original request/key through
personal read-only POST /api/notes/create/receipt. Current authority, owner, scoped
receipt action/hash/expiry and present note ID are checked without replay/pruning
or a note write. Present confirms and removed terminates without recreation.
Only an unissued result may proceed through the original keyed writer within the
safe client retry window; pending/expired/unknown replies hold. No raw cached note
content is exposed. Removed recovery gets an explicit EN/ES terminal message.

This extends the preceding mounted-only recovery checkpoint; it still has no
persistent journal or navigation/reload/native restart guarantee. An absent key
is not a restored-database exactly-once guarantee. No new queue/scheduler/device
permission. Source cases unrun; real locks, races, deletion/owner changes, fault/
restore and lifecycle acceptance remain open.

## Note-create journal foundation — 2026-10-25 (#135, source only)

The note adapter now wraps the existing owned exact-request journal; it does not
add another queue or migrate legacy unowned notes. Separate current-session note
owner scopes share household/generation retirement. One strict64KiB request fits
inside a96KiB journal; bytes/key/issuedAt and owner expectations remain immutable.
Every send requires renewed context, verified storage baseline, explicit recovered
review and unissued receipt inspection. Paused matching-owner inspection/dismissal
remains possible; expired/changed/unknown work holds. New readiness gates and the
existing queue adoption gates remain off/unmodified.

The current note sheet still uses mounted recovery. Adapter initialization,
persist-before-first-send, restored request review and exact terminal dismissal/
storage recovery UI remain next; no restart persistence is claimed yet. Injected
journal/owner cases authored only, all unrun; native process death/storage faults,
logout/role/household retirement and actual durable outcomes remain acceptance.

## Note sheet owned-journal adoption — 2026-10-25 (#135/#499, source only)

The sheet now lazily adopts the existing note journal when the server advertises
retained rollback readiness. New creates stage exact work before send; restored
work is explicitly reviewed and inspected, with no automatic replay. Current
presence/removal settles terminally, pending/unknown/expired holds, and only
unissued within the24h window can use the original keyed writer. Read-only proof
inspection remains possible after the shorter send window. Shared snapshot display
metadata is removed only when rebuilding the strict original intent.

Exact storage failures block new sends and expose explicit Retry recovery. Confirmed
terminal results are retained while local cleanup is repaired; repairing alone
never sends another create. Owner/permission loss clears the visible personal
surface, preserving stored work for existing retirement controls. No adopted
storage failure falls back to unowned or mounted-only sends. Non-adopted servers
retain mounted behavior. Flags remain off/unmodified; rollback readiness must stay
advertised until pending journals are reconciled. Source cases are injected/unrun,
not browser/process-death/replica/retirement/physical-device acceptance. No API/DB/
cache/storage initialization, QA/build/browser/native/provider/release occurred.

### Wishlist write foreground limits — 2026-10-25 (#135)

Wishlist web source moves all four Wishlist writes onto
the existing shared15-second foreground deadline and256KiB JSON cap (#135).
Missing/malformed/oversized replies enter the existing action-specific uncertain
paths, retaining original mutation keys and drafts/confirmation. Status failures
still inspect canonical state through bounded reads; no automatic write replay or
rollback is inferred. Definitive refusal and matched-success validation remain.
JSON-only bridges retain post-parse bounds. Exact-key oversized-delete source
coverage authored only. No QA/test/check/build/browser/CI/API/DB/native/provider/
push/merge/deploy ran. Real timeout/retry/concurrency/role and full acceptance open.

### Reward-board write deadlines — 2026-10-25 (#135/#134)

Rewards board source completes reward-board foreground
transport bounds (#135/#134): claim/approval now share15-second whole-request
waits and256KiB JSON decode caps with existing exact target recovery. Missing/
malformed/oversized replies retain original keys and review;408/409/425/429/5xx
also retain keys rather than infer rollback. Parsed matched success still alone
updates XP/claim/given state; no automatic replay or local point charge added.
Existing localized error/review surfaces remain. Deadline/oversize exact-retry
source cases authored only. No QA/test/check/build/browser/CI/API/DB/native/provider/
push/merge/deploy ran. Actual locking/replay/role/timeout/rendered and native
lifecycle acceptance remain open; this is not release or durable-queue acceptance.

### Original-owner chat composition and uploads — 2026-10-25 (#135/#136)

Chat/API source binds chat composition to original
account/household/session (#135/#136). Modern GET advertises a strict writeContext;
the client freezes it before uploads and includes it in exact send bytes. New
/send and /attachments/owned routes require those preconditions while sharing
canonical legacy handlers/effects. Unsupported old servers cannot silently strip
fields via a legacy fallback. Unknown support keeps drafts local. Fresh user ->
household locks renew session/feature before message effect/replay, upload row
creation and post-file publication check. Lost upload authority uses existing
exact unclaimed-file compensation. Read acknowledgments now renew the same
locks before appending non-FK read_by IDs. Upload/send/read waits are bounded;
unknown sends keep original keys and late retired uploads do not trigger sends.
Legacy endpoints/body formats remain supported. Source contract/API/UI/paired/
upload-fault cases authored/adapted only. No QA/test/check/build/browser/CI/API/DB/
native/provider/push/merge/deploy ran. Actual PG/filesystem/race/rollback/native/
aging/lifecycle acceptance remains open; no persistent message queue is claimed.

Modern read writeContext is `{protocol:"herewoven.message-owner.v1",userId,familyId,generation}`. This is private context, not a token or authority. Optional legacy message fields expected_user_id/expected_family_id/expected_generation must be all absent or all present and match the authenticated actor. POST `/api/messages/send` requires them and an Idempotency-Key, stream-bounds JSON at64KiB and delegates to the same message.create receipt/effect. POST `/api/messages/attachments/owned` requires X-Herewoven-Message-Owner with exact strict context and delegates to the same bounded multipart/storage/compensation handler. Existing message/attachment endpoints remain legacy-compatible; supplied owner constraints still enforce. Neither strict endpoint falls back to a legacy write URL.

The client captures context before asynchronous photo work and masks the thread on generation/context change. Missing marker keeps composing local with EN/ES explanation. Request deadlines are15seconds, upload/read-ack JSON caps32KiB and send cap256KiB. Network/parse/timeout and408/409/425/429/5xx send uncertainty retains original key/body. This is mounted recovery only: no new persistent queue, receipt-retention extension, original-send age guarantee or automatic retry. Existing unbound-media pruning/file compensation and wider erase/claim/rollback/lifecycle races still require real acceptance.
