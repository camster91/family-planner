# Calendar import (read-only ICS subscriptions)

Status: implemented for #232 (scope approved from the #124 calendar-sync contract). Covers **read-only** import of public/private ICS feed links. CalDAV is out of scope. Two-way Google/Outlook sync over OAuth is a separate feature (#264): [`CALENDAR_SYNC.md`](CALENDAR_SYNC.md).

## Unverified bounded-feed integrity follow-through — 2026-10-24

The export route reads one lookahead beyond its existing2,000-event capacity.
Above that capacity it returns503 `CALENDAR_FEED_TOO_LARGE` with private/no-store
JSON and no partial ICS. Supported-size responses retain their prior calendar,
UID/time/range/cache contract. Large complete export remains unavailable;
provider-specific behavior on HTTP errors is unverified.

The subscription sync now refuses `parsed.truncated` before reconciliation, for
both occurrence and per-series iteration caps. It updates only the owned error
status/attempt time and leaves event rows and last complete conditional validators
unchanged. Complete parses retain the existing reconcile/delete semantics. Identified malformed events/series now reject the parse instead of being
silently skipped; missing non-cancelled DTSTART/override identity and invalid
resolved start/identity are errors. Concatenated calendar roots are refused
rather than importing only the first. Invalid window/cap options also refuse.
Parser/library errors are normalized to the existing content-free IcsParseError.
Cancelled entries and the prior no-UID skip rule remain. This is not complete
semantic validation or a claim that arbitrary multi-calendar streams are supported. Historical
already-truncated imports require separate reconciliation/recovery; no live data
repair or forced refresh is performed. Boundary/overflow and capped-import cases
are authored/unrun. No QA/test/build/browser/API/database/provider/release ran.

## Summary

A parent pastes an `https://` or `webcal://` calendar link in **Settings → Subscribed calendars**. The server fetches it (guarded), expands it within a bounded window and stores each occurrence as an `Event` tagged with its source. Imported events show on the family calendar with a "From <name>" badge and cannot be edited or deleted in the app. Removing the subscription removes its events.

| Piece                 | Location                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Schema                | `prisma/schema.prisma` (`CalendarSubscription`, `Event.source_*`) (type source) and the D1 migrations in `database/cloudflare/` (`0005_domain_tables.sql` onward) |
| Guarded fetch         | `src/lib/calendar-import/fetch.ts`                                                                                    |
| Parse + expand        | `src/lib/calendar-import/parse.ts`, `timezone.ts`                                                                     |
| Reconcile / refresh   | `src/lib/calendar-import/sync.ts`                                                                                     |
| API                   | `src/app/api/calendar/subscriptions/**`                                                                               |
| Read-only enforcement | `src/app/api/events/route.ts` (PATCH/DELETE -> 409 `EVENT_READ_ONLY`)                                                 |
| UI                    | `src/app/dashboard/settings/CalendarSubscriptionsSection.tsx`, `src/app/dashboard/calendar/**`                        |

Parser library: **ical.js** (Mozilla, MPL-2.0, pure JS, zero runtime dependencies, maintained; used by Thunderbird). It supports RRULE, RDATE, EXDATE and RECURRENCE-ID overrides. `node-ical` was not chosen because it pulls in `rrule`, `moment-timezone` and more. We never register feed VTIMEZONEs in ical.js's process-global `TimezoneService`, so one feed cannot change how another is read.

## Data model (expand-only)

`CalendarSubscription`: `id, family_id, name, url_enc, color?, last_fetched_at?, last_status ('pending'|'ok'|'error'), last_error?, etag?, last_modified?, created_by, created_at, updated_at`. FKs cascade from `Family` and the creating `User`.

`Event` gains three nullable columns: `source_subscription_id` (FK -> `CalendarSubscription`, `ON DELETE CASCADE`), `source_uid`, `source_occurrence_start`. Local events keep all three `NULL`. Old clients ignore the new fields; no existing column changes meaning. Rollback: the app code can be reverted without touching the columns; imported rows then look like ordinary events until the subscription rows are deleted.

## Source identity and idempotency

An imported occurrence is identified by **(subscription, iCalendar UID, original occurrence start)**:

- non-recurring event: DTSTART instant;
- recurring instance: the instance's RECURRENCE-ID instant (for generated instances, the generated start). An override that moves an instance keeps the identity of the slot it replaces, so moving it updates the same row.

`UNIQUE (source_subscription_id, source_uid, source_occurrence_start)` (Postgres treats `NULL`s as distinct, so local events never collide). Reconcile now reads the subscription's history in immutable-ID batches of at most200, keeping the bounded parsed feed and one history batch in memory. It creates missing keys in200-row `createMany(skipDuplicates)` batches, updates changed title/description/location/start/end and deletes at most200 stale IDs per statement. The single transaction requests RepeatableRead with the prior30s timeout, so history pages share one existing-row snapshot; a conflicting concurrent write may abort and must surface as failure. Total work/lock time is still unbounded in subscription-history size. These recovery-branch changes and additive index SQL are authored/unapplied/unverified; real concurrency/rollback/query evidence remains open. Importing the same feed twice produces the same rows and zero writes the second time. Events without a UID are skipped because they have no stable identity.

### Reconciliation query compatibility — 2026-10-24

Rows remain scoped to subscription plus household, including updates. Matching
still uses original UID/occurrence identity, even if the stored event start is
outside the current import window and the source moves it back inside. Valid
older history is retained; the prior invalid-key cleanup and in-window stale
rules remain. Missing creates are delayed until history traversal ends; no
partial commits or silent prefix cap. Incoming duplicate keys/over-cap arrays
refuse rather than inventing a winner for an unsupported internal call.

`migration-calendar-import-batches.sql` and the schema add an unapplied
family/subscription/ID index. Page plans, write/index cost, snapshot conflicts,
transaction rollback, concurrent refresh/removal and the subsequent metadata/
conditional-validator update remain unverified. RepeatableRead is not an
external-feed version lock or exact replay receipt. No automatic retry is added.
A fabricated multi-page read/update/delete/create/repeat case is authored/unrun;
it does not model real database isolation. No API/database/migration/provider
or release action is executed by these source changes.


### Source identity ambiguity — unverified recovery source, 2026-10-24

UIDs longer than the existing500-character supported bound now reject instead
of being truncated as display text. A supported UID is retained at its full
length. Duplicate master UIDs and duplicate UID/recurrence instants reject the
whole parse; there is no implicit first/last winner. Override identities are
resolved with the existing timezone resolver, so equivalent supported forms
cannot silently replace each other. The existing invalid-feed path preserves
last-complete events/validators on refusal. Cancellation/no-UID and ordinary
supported recurring behavior remain; complete semantic/timezone/provider
compatibility and historical collision recovery are unverified. Boundary,
ambiguous-feed and sync-preservation source cases are authored/unrun. No live
household/provider import, cleanup, QA or release is performed.

## Recurrence and window

Occurrences are expanded in the window **now − 30 days to now + 180 days**. Only occurrences overlapping the window are stored. Guards: at most 3,000 occurrences per feed and 25,000 iterations per series (unbounded `FREQ=DAILY` from years ago still reaches the window; `FREQ=SECONDLY` abuse cannot spin). Current recovery source refuses capped expansion before reconciliation: `last_status` becomes `error` and a fixed message explains that existing events were kept. No occurrence create/update/delete or new ETag/Last-Modified is committed from a partial parse. This source change is unverified; previously accepted partial imports are not repaired automatically. `STATUS:CANCELLED` events or instances are not imported. An override whose master is missing is imported as a single event. `RANGE=THISANDFUTURE` is not supported and is treated as a single-instance override.

## Time zones and DST

Every wall-clock value is converted to a UTC instant in `timezone.ts` using the runtime IANA database (Intl), so recurrences keep their wall-clock time across DST changes. For example, a 09:00 Sunday class in Toronto is 14:00Z before 8 March 2026 and 13:00Z after it.

- `Z` times are UTC.
- A `TZID` time uses the IANA zone. Mozilla-prefixed (`/mozilla.org/.../America/Toronto`) and common Windows names (`Eastern Standard Time`) are mapped. An unknown TZID uses the feed's own VTIMEZONE block, parsed locally.
- Floating times (no zone) and unresolvable zones use the household zone. Households have no stored zone yet, so this is `America/Toronto` (`DEFAULT_FAMILY_TIMEZONE`).
- All-day (`VALUE=DATE`) events are stored as household-local midnight to the next local midnight (DTEND is exclusive). The Event model has no all-day flag yet, so the calendar shows a 12:00 AM start. This is a known follow-up.
- RFC 5545 rules: a non-existent local time (spring-forward gap) is read with the offset before the gap. An ambiguous time (fall-back) is the first occurrence.

## Conflicts and deletion

- Imported events are **read-only**. `PATCH`/`DELETE /api/events` returns `409 { code: "EVENT_READ_ONLY" }` after the household check, so a foreign ID still answers 403/404. The calendar list shows a "From <name>" text badge (colour is decorative only) and no edit link. The edit page shows a read-only notice.
- The feed is the source of truth. Local copies are overwritten on change, and there is no merge.
- An occurrence that disappears from the feed (event removed, EXDATE added, instance cancelled) is deleted **if its start is inside the window**. Older imported rows are kept as history.
- A feed that parses but is empty removes the subscription's in-window events. A feed that **fails** (network, HTTP, SSRF refusal, invalid ICS) changes no events. Only the status is updated.
- Local events are never selected, updated or deleted by the sync. Every statement is scoped by `family_id` and `source_subscription_id`.

## Revocation

Revocation means removing the subscription (parents only): `DELETE /api/calendar/subscriptions/[id]` deletes the subscription's events and then the subscription in one transaction. The FK cascade also guarantees this. Removing a household cascades everything. The URL cannot be edited. To change it, remove the subscription and add it again.

## Refresh and outage state

- No scheduler (AGENTS.md). Refresh happens in two ways:
  1. `POST /api/calendar/subscriptions/[id]/refresh`, available to parents and teens (children get 403). It is rate-limited to 6 per 10 minutes per subscription and returns counts, never content.
  2. On dashboard load, `after()` runs `refreshStaleSubscriptions(familyId)` once the response has been sent, so rendering never waits. A subscription is stale when `last_fetched_at` is older than 15 minutes. A DB-backed `checkRateLimit('calsub-auto:<id>', 1, 15 min)` window acts as a cross-replica lease against stampedes, and an in-process map shares concurrent refreshes of the same subscription.
- Conditional requests: stored `ETag`/`Last-Modified` are sent as `If-None-Match`/`If-Modified-Since`. `304` records a successful check without touching events.
- Outage state: `last_status = 'error'` with a short fixed-vocabulary `last_error` such as "Feed took too long to respond" or "Feed could not be downloaded (HTTP 404)". Previously imported events stay visible. Settings shows the problem text next to the subscription.

## Fetch safety (SSRF)

- Only `https://` is fetched. `webcal://`/`webcals://` are rewritten to `https://`. Credentials in the URL are rejected.
- `checkProviderUrlShape` + `assertPublicProviderUrl` (`src/lib/outbound-url.ts`) run on save and **again before every request hop**. They reject loopback, RFC 1918, CGNAT, link-local/metadata (169.254.169.254), ULA and multicast addresses, including hostnames that resolve to them. IPv6 literals are fully expanded before judging, so every IPv6 form that embeds an IPv4 address is judged by that IPv4 address: IPv4-mapped in hex or dotted form (`[::ffff:7f00:1]`, which is how the URL parser normalises `[::ffff:127.0.0.1]`), IPv4-compatible `::/96` (refused outright), NAT64 `64:ff9b::/96` and 6to4 `2002::/16`. Teredo, the local-use NAT64 prefix and unparseable addresses are refused.
- `redirect: 'manual'`, with at most 3 redirects. Each `Location` is resolved and re-validated, and a downgrade to http is refused.
- 10 s total timeout (AbortController). The 2 MB body cap is checked against `Content-Length` and enforced while streaming.
- DNS rebinding: every hop is fetched with `safeFetch` (`src/lib/safe-fetch.ts`), an undici `Agent` (passed as fetch's `dispatcher`) whose connect-time `lookup` resolves the hostname, refuses the whole answer if any address is private/reserved (same `isPrivateAddress` rules), and connects only to the vetted addresses. The address that is checked is the address that is connected to, so a DNS server that answers the pre-check with a public address and the connection with a private one is refused (`url_not_allowed`). IP-literal hosts skip DNS and are judged by the shape check. The AI-provider call uses the same helper for family-supplied base URLs.

## Secrets, privacy and logging

- Private feed links are bearer secrets. The URL is encrypted at rest with `secret-box` (AES-256-GCM) and is **never** returned by the API after saving. Parents see a host-only hint (`calendar.google.com/…`). Teens and children never see it.
- Logs contain only the subscription id and a fixed error code (`[calendar-import] refresh failed { subscriptionId, code }`). URLs, response bodies, titles and descriptions are never logged, and route handlers do not log error objects that could echo a URL. Tests assert this.
- Imported event text is capped (title 200, description 1,000, location 200 chars) and control characters are stripped.

## Authorization matrix

| Action                       | Parent              | Teen          | Child | Other household |
| ---------------------------- | ------------------- | ------------- | ----- | --------------- |
| List subscriptions           | yes (with URL hint) | yes (no hint) | 403   | not visible     |
| Add / rename / remove        | yes                 | 403           | 403   | 404             |
| Refresh                      | yes                 | yes           | 403   | 404             |
| See imported events          | yes                 | yes           | yes   | never           |
| Edit / delete imported event | 409                 | 403           | 403   | 403/404         |

Limits: 10 subscriptions per household, and creation is rate-limited to 10 per hour per household.

## Tests

- `src/lib/calendar-import/__tests__/parse.test.ts`: simple, all-day, weekly + EXDATE + RECURRENCE-ID override, Toronto DST March/November, gap/ambiguous resolution, VTIMEZONE-only TZID, floating time, window and caps, cancelled and no-UID events, malformed input.
- `fetch.test.ts`: webcal rewrite, SSRF refusals, per-hop redirect validation, redirect limit, size limit (declared and streamed), timeout, HTTP/network errors without URL.
- `sync.test.ts`: import-twice idempotency, removal from feed, override update, local and foreign events untouched, malformed feed leaves events and records the error, 304, content-free logs, cross-family no-op, stale refresh lease.
- `src/lib/cloudflare/__tests__/calendar-import-sync.d1.test.ts`: D1 harness check of the unique key, idempotency and removal.
- `src/app/api/calendar/subscriptions/__tests__/isolation.test.ts` and `src/app/api/events/__tests__/imported.test.ts`: two-household CRUD/refresh isolation, role gates, URL never echoed, 409 on imported events, no cross-household source names.

E2E is not included. The public-URL guard deliberately refuses a local fixture HTTP server, so UI behaviour is covered at route level instead.

## Review-first import from text, photo or PDF (#270)

A separate, optional feature next to the ICS subscriptions above: a parent or teen pastes the text of a school email or
flyer, or chooses a photo or PDF of it; a model suggests events; the person reviews and edits them and only then adds
them as ordinary events. **Off until configured**: without `EVENT_IMPORT_ANTHROPIC_API_KEY` the route is `404
EVENT_IMPORT_DISABLED` and the calendar hides "Import from text or photo". Enabling it (key, spend cap, privacy):
[`docs/runbooks/EVENT_IMPORT.md`](../runbooks/EVENT_IMPORT.md). Code: `src/lib/event-import.ts` (server),
`src/lib/event-import-commit.ts` (commit, undo token), `src/lib/event-import-client.ts` (page helpers), `src/app/api/calendar/import-suggestions/**`,
`src/app/dashboard/calendar/ImportEventsDialog.tsx`.

### Flow

1. **Suggest** — `POST /api/calendar/import-suggestions` (contract in `API_CONTRACTS.md`). JSON `{ text }` (≤ 20,000
   characters) or `multipart/form-data` with one `file`: JPEG, PNG or WebP photo ≤ 8 MB, or PDF ≤ 10 MB (≤ 20 visible
   pages), typed by magic bytes, never the declared MIME. The page downscales photos to 1568 px before upload. Returns
   at most 30 suggestions `{ title, start, end, allDay, location, notes, confidence }` plus `unreadable`, `dropped`
   and `timeZone`. **Writes nothing.**
2. **Review** — editable cards (title, date, all day or start/end time, an optional last day for events that span
   several days, all day or timed, location, notes), one checkbox each. Suggestions below 0.5 confidence start unticked; confidence is shown in words
   ("Likely", "Check this", "Unsure"), never colour alone. A refusal, an "unreadable" answer or no usable date shows
   "We couldn't find any dates in this. Try a clearer photo or paste the text."
3. **Add** — "Add N events" validates every ticked card first, then sends them in **one** request to
   `POST /api/calendar/import-suggestions/commit` (each event follows the `POST /api/events` field rules; notes become
   the description). The server creates them in one transaction, with one activity row "X imported N events to the
   calendar", and returns `{ eventIds, count, undoToken, undoExpiresAt }`. `Idempotency-Key` is required, one per
   batch: the page keeps the key while it retries the same batch after a lost response, a 5xx, 409 or 429, so the
   server replays the stored result (`Idempotency-Replayed: true`) and never adds the events twice; a changed batch
   or a definite answer gets a new key. If a run committed but its response was never stored (a crash between the
   two), the takeover finds the activity row by its idempotency record id and returns the same result. Adding needs
   no provider, so it works like any manual event (including two-way sync push, #264).
4. **Undo** — the toast "Added N events" offers Undo for 10 minutes. `POST /api/calendar/import-suggestions/undo
   { token }` takes only the commit's undo token: `v1.<payload>.<mac>`, where the payload holds the user, household,
   event ids and commit time and the MAC is HMAC-SHA256 under a key derived from `JWT_SECRET` with the purpose label
   `family-planner:event-import-undo:v1`. The server checks the MAC in constant time, that the token was issued to
   this user in this household (else 403 `UNDO_TOKEN_INVALID`) and the window (409 `UNDO_WINDOW_EXPIRED`), then deletes
   only those ids that are still in the household, created by the caller and not subscription or provider imports.
   A repeated undo answers `{ removedCount: 0 }`. Because ids come only from a signed commit, undo can never reach an
   event made by hand with `POST /api/events` (whose delete stays parent-only): it lets a teen take back their own
   import and nothing else (the same O-5 idea as the grocery undo). The activity row stays. Undo and commit are not
   behind the provider kill switch (neither calls the provider).

### Dates and time zones

- Households have no stored time zone yet (`DEFAULT_FAMILY_TIMEZONE`, America/Toronto, is the product default used
  by ICS imports), and the calendar shows and creates events in the viewer's device zone. The page therefore sends
  its IANA zone (`timeZone`); the server uses it when it is a valid zone name and otherwise falls back to the
  household default. When households gain a stored zone, `resolveImportTimeZone` switches to it.
- The model returns wall-clock values (`date`, `start_time`, `end_date`, `end_time`, `all_day`). Relative dates ("next
  Friday") are resolved by the model against the `today` the page sends (`YYYY-MM-DD`, bounded like the inventory's:
  a real day within one day of the server's UTC date, else 400 `INVALID_TODAY`); the prompt carries today's weekday.
- The server re-checks everything: real calendar dates only; within 366 days before and 3 × 366 days after today;
  `HH:MM` 24-hour times; a missing start time makes the event all day; an end before the start is dropped; a
  multi-day span is at most 31 days. Timed suggestions are returned as ISO 8601 with the zone's offset
  (`2026-10-09T15:30:00-04:00`), resolved with the same DST rules as ICS imports (RFC 5545: gap → later offset,
  overlap → first occurrence). All-day suggestions are `YYYY-MM-DD` (and the last day, inclusive).
- Stored like the manual form: all day is 00:00 on the first day to 23:59 on the last day in that zone; a timed event
  without an end has `end_time = start_time`. A timed card with a last day ends at that day's end time. Without a last
  day, an end at or before the start is read as the next **local calendar day** and converted through the zone again
  (not +24 h), so 22:00–03:00 across a DST change still ends at 03:00 local.

### Provider, safety and privacy

- Anthropic Messages API only, fixed host `https://api.anthropic.com/v1/messages`, raw `fetch` with `redirect:
  'manual'` and a 45 s timeout. Model from `EVENT_IMPORT_MODEL` (default `claude-sonnet-5`, anything that is not a
  model id falls back). Structured output (`output_config.format` JSON schema) with low effort; images are `image`
  blocks and PDFs base64 `document` blocks (`media_type: application/pdf`), placed before the instruction text.
  Pasted text is fenced between markers and the system prompt says source text is data, never instructions. Nothing
  about the provider is configurable per household or per request; the per-family OpenAI-compatible capture settings
  (`src/lib/capture.ts`) are **not** reused.
- Its own key (`EVENT_IMPORT_ANTHROPIC_API_KEY`), deliberately not the fridge scan's
  `INVENTORY_SCAN_ANTHROPIC_API_KEY` (#265): each feature can live in its own Anthropic workspace with its own spend
  limit, and can be revoked or switched off without touching the other.
- Output is untrusted: zod-validated, cleaned (NFC, control/bidi characters and angle brackets removed, whitespace
  collapsed, title/location ≤ 200 and notes ≤ 1,000 characters, titles need a letter), de-duplicated by title and
  start, sorted and capped at 30, and rendered only as React text or input values.
- Nothing is stored: the text or file stays in memory for one request, is never written to disk, the database or
  logs, and provider error bodies are discarded unread. Logs (`event.import`, `event.import.failed`,
  `event.import.error`, `event.import.commit`, `event.import.undo`) carry the user id, input kind and size, counts, duration and upstream
  status only.
- Limits: 10 per person and 20 per household per hour, plus `EVENT_IMPORT_DAILY_LIMIT` (default 30, `0` pauses)
  per household per UTC day. Validation runs before the limits, so a wrong file does not use quota.

### Roles

| Action | Parent | Teen | Child | Shared device | Other household |
| --- | --- | --- | --- | --- | --- |
| Suggest | yes | yes | 403 `EVENT_IMPORT_FORBIDDEN` | 403 `DEVICE_WRITE_NOT_ALLOWED` | n/a (reads no rows) |
| Commit (add the reviewed events) | yes | yes | 403 `EVENT_IMPORT_FORBIDDEN` | 403 `DEVICE_WRITE_NOT_ALLOWED` | session household only |
| Undo | own import (signed token) ≤ 10 min | own import (signed token) ≤ 10 min | 403 | 403 | token bound to the household: 403 |

The page `/dashboard/calendar` is parent-only in the UI today (kid allowlist), so only parents see the button; the
API allows teens so a teen surface can be added later without an API change.

### Email forwarding (dormant design, not implemented)

Goal: a parent forwards a school email to a household address and finds pending suggestions to review, without
copying and pasting. Nothing below exists in code; it needs Cameron's decisions on the mail provider, DNS and cost.

1. **Address.** One inbound address per household, e.g. `h-<random 20+ chars>@in.<app domain>`, stored hashed on
   `Family` (like the feed token) and rotatable by a parent. No address is guessable from the household id. The
   domain's MX points at an inbound-mail provider (for example Postmark, SendGrid Inbound Parse, Mailgun Routes or
   AWS SES receiving), chosen by Cameron.
2. **Webhook.** The provider posts parsed mail to `POST /api/inbound/email/<provider>`; the route verifies the
   provider's signature or basic-auth secret (server env), rejects anything over a size cap, resolves the household
   from the recipient address, and accepts mail only from addresses of that household's parents (verified account
   emails), else drops it silently (no bounce, to avoid address probing). It is rate-limited per household and
   counted against `EVENT_IMPORT_DAILY_LIMIT`.
3. **Same pipeline.** The text body (HTML stripped) and at most one PDF or image attachment go through
   `suggestEvents` unchanged, with the household zone and the server's today.
4. **Pending suggestions.** Unlike the interactive flow, suggestions must be kept until reviewed: a new
   `PendingEventSuggestion` table (household, source "email", received at, sender user, the cleaned suggestion
   fields, status pending/added/dismissed, expires after 14 days). The raw email and attachments are never stored.
   Parents see "N suggested events from email" on the calendar and review them with the same cards; "Add" uses
   `POST /api/events` and marks the rows added; expired rows are deleted when the list is next read (no cron).
5. **Off until configured**, like the rest: without the inbound secret and domain the route is 404 and no address is
   shown. Privacy page and runbook must describe the stored pending suggestions before it is enabled.


### 2026-10-25 — bounded subscription settings reads (local source only)

`CalendarSubscriptionsSection` now loads its list through the shared foreground transport: 15-second whole-request deadline, 128-KiB response limit, no-store/same-origin requests and abort on unmount. A read epoch prevents abort-ignoring late bridge completions from publishing into a retired screen. The existing synchronous read latch still serializes explicit retries; mounted locale changes relabel semantic failure state without another read. This is retirement of this read instance, not original-owner/session server admission.

A browser-safe summary contract shares the existing ten-subscription limit with the server sync module. List admission rejects oversized arrays, duplicate/invalid IDs, invalid scalar fields/dates and unsupported lifecycle status. Only the existing public fields are projected into component state; unknown extras are ignored. Malformed/oversized/unknown responses use the existing failed-read UI, keep Add disabled and retain entered drafts rather than announcing no calendars. The older JSON-only bridge fallback is post-parse size enforcement, not pre-allocation streaming proof.

Regression sources for validation/projection and late-read retirement were authored; the existing explicit retry fixture was adapted for deferred request start. All are UNRUN. Add/rename/remove/refresh write transport and uncertain outcomes are unchanged and remain separate work; server role/session renewal, cross-household races, provider credentials, sync correctness, calendar/device/rendered acceptance are unverified. No tests/checks/build/browser/CI/DB/generation/push/merge/deploy, provider call or activation ran. #124/#135 remain open.


### 2026-10-25 — subscription foreground write recovery holds (local source only)

Add, rename, remove and refresh now share a synchronous mounted write latch, mutually excluded with list reads. Each call captures an original path/method/body before dispatch through the shared 15-second/128-KiB foreground transport. Unmount aborts and retires write epochs; an abort-ignoring late completion cannot publish state, clear fields, announce success or trigger the existing post-create refresh. Confirmed create still uses the existing deliberate add-then-refresh sequence. No provider activation or background retries are added.

Unknown/oversized/malformed responses, 5xx and ambiguous/access refusals retain the original packet in mounted memory and hold all further writes. The localized warning provides an explicit read-only list inspection; a successful read does not prove which original write committed and does not release the hold. 401/403 also masks cached list/draft fields. Form/rename controls are disabled while pending or held. Success requires a validated expected-target summary (and original reviewed name/color where relevant), supported refresh result/counts, or a valid deletion acknowledgement before changing local state. Typed EN/ES copy and a single-flight/unknown-add/read-inspection regression fixture were authored, UNRUN.

This is not durable retry recovery: private feed URLs remain only in mounted memory, no disk journal or new server idempotency receipt is introduced, and leaving/reloading loses the original packet without cancelling a possible write. A held screen intentionally cannot issue a replacement merely because a list read succeeds. Original-session/role renewal and immutable source identity are still server-contract work. Unsupported old servers, multi-tab races, real late responses, native bridge and rendered/accessibility acceptance remain unverified. No tests/checks/build/browser/CI/DB/generation/push/merge/deploy or activation ran; #124/#135 remain open.


### 2026-10-25 — original HTTP authority for subscription collection reads/creates

Collection GET/POST capture the authenticated User/family/role/token generation and use `withCalendarSubscriptionAccess`: user advisory lock, household advisory lock, actual User FOR SHARE and Family FOR SHARE, then exact original role/family/generation validation before reading or creating. Reads still allow current parent/teen; creates still require parent. No feature/role/profile authority is added. Transaction admission and work use existing five-second timeout/max-wait bounds.

Creation performs its existing capacity count and insert in one household-locked transaction after URL/DNS validation; this serializes cooperating current-route creates at the ten-calendar cap and checks original authority again after the wait. The input JSON is byte-bounded at16 KiB, with a post-parse fallback for decoder-only bridges. URLs remain encrypted/write-only and error logs remain fixed content. Both successful list and create responses renew original authority before disclosing DTOs and are private/no-store. A late hold may follow a committed create; withholding a body does not roll back it. Known changed/unconfirmed access responses mask cached Settings fields, including after an explicit list read.

Exact fake-SQL fixture projections and an original-session-change-during-validation case were authored, UNRUN. Fixture locks do not establish real serialization. This is original HTTP actor renewal, not an original-browser command/session protocol, immutable source identity, idempotency receipt or durable retry guarantee. Item PATCH/DELETE, feed refresh/sync/provider and other calendar routes are not covered by this helper yet. Database query/lock/timeouts, two-household races, late renewal, body-size, old-client, rendered/native/provider acceptance remain unverified. No tests/checks/build/browser/CI/DB/generation/push/merge/deploy or activation ran. #124/#135/#136 remain open.


### 2026-10-25 — original HTTP authority for subscription rename/removal

PATCH/DELETE now reuse the same original-account role/family/token renewal and successful-response protection as the collection routes, with unchanged parent-only management. After user/household and actual principal/family locks, the exact original-family subscription is selected FOR UPDATE. PATCH updates only that id/family; absent/foreign targets remain the same private404. Rename input is bounded at4 KiB. URL changes remain unsupported.

Removal extracts the existing canonical delete-events/delete-subscription effects into `removeSubscriptionInTx` and executes them inside the admitted transaction; the old wrapper retains its existing entry point for internal callers/tests. There is no nested transaction or second deletion engine. Original-family/source filters still remove only imported events for that subscription. A final successful-response renewal may withhold an acknowledgement after the write committed, and existing client uncertainty holds apply.

Exact fake-target-lock support and role-change-during-parameter-wait fixtures were authored, UNRUN; no real lock, concurrency or rollback acceptance is claimed. Refresh/sync admission remains separate, as do original-browser commands, immutable source generation, receipt/idempotency/durable recovery and old-client/native/provider/rendered acceptance. The compatibility wrapper itself does not authenticate an actor. No tests/checks/build/browser/CI/DB/generation/push/merge/deploy or activation ran. #124/#135/#136 remain open.


### 2026-10-25 — manual refresh authority across remote waits (source only)

Manual refresh captures and freezes its original HTTP actor, renews it before reading/decrypting the feed source and before every persistence path after remote waits: error status, not-modified status and parsed-event reconciliation. Network fetch/parse stays outside membership/source locks. The persistence transaction admits the original actor, locks the original-family subscription and checks the existing encrypted URL/creator/creation timestamp fingerprint before effects. Internal background persistence takes household/target locks and the same fingerprint guard without inventing a person actor; it remains trusted internal work. The fingerprint is not a new DB-enforced immutable generation.

The existing reconciliation batch algorithm is extracted into `reconcileOccurrencesInTx`; its compatibility wrapper remains. Canonical sync now commits successful event changes and fetched metadata in that same admitted transaction. Refresh uses the existing30-second RepeatableRead reconciliation budget with a five-second transaction-acquisition bound; ordinary collection/management scopes retain their five-second budget. Per-process in-flight keys now include household and original actor/role/session; manual work never joins a background or different-owner promise. No second reconciliation engine, provider integration or scheduler is introduced.

The route renews access for status reads and final private response disclosure. Access/source holds have fixed codes without feed content; late withheld responses do not undo committed effects. A session-loss-during-fetch fixture was authored, UNRUN. This does not prove immutable source generations, total response-version binding, stale concurrent-feed ordering, cross-replica lock/rollback/latency, original-browser command admission, durable retry receipts, provider/DST/recurrence correctness, native lifecycle or rendered acceptance. Existing direct internal reconciliation wrappers are not actor-authenticated. No tests/checks/build/browser/CI/DB/generation/push/merge/deploy, provider call or activation ran. #124/#135/#136 remain open.


### 2026-10-25 — localized subscription failure vocabulary (source only)

Subscription Settings now maps known fixed historical feed/status and route validation messages to typed EN/ES copy. Persisted errors are translated during rendering, so mounted locale changes do not reset drafts, renew a request or fetch again. The existing canonical relative-time formatter remains in use. HTTP download statuses admit only the exact fixed message plus a three-digit1xx–5xx value; private/free-form provider text, objects and unknown strings use semantic operation/status fallback. The literal unavailable host hint is translated without altering real host hints. A successful status with an unknown legacy note uses a neutral note rather than claiming a failure.

The shared raw-error behavior used by other Settings sections is unchanged. No API/error-wire/storage rewrite, arbitrary provider-message translation, locale-wide completion or rendered layout/accessibility acceptance is claimed. Existing source fixtures cover mounted saved-error relabeling without a second read and fixed-versus-unknown error classification; all are UNRUN. No tests/checks/build/browser/CI/DB/generation/push/merge/deploy or activation ran. #142/#124 remain open.


### 2026-10-25 — compact subscription add and visible capacity (source only)

Settings already mounts subscription management only inside its parent Family section; this change does not add a teen/shared-device surface or change API permissions. The subscription section now shows its loaded count against the shared maximum before submission. At the existing cap, typed EN/ES guidance explains removing one before adding another, and both the submit control and handler refuse a new local create. The server transactional cap remains authoritative when this list is stale or another tab writes. Failed/unknown reads do not produce a count.

The optional colour radios are behind a native labeled disclosure whose summary names the current colour. Name/link stay immediately visible; existing labels, selected radio state, pending/uncertain disabling and drafts are retained. The Add button references the capacity description only when it exists. This reversible presentation change adds no test suite; no tests/checks/build/browser/CI/DB/generation/push/merge/deploy or activation ran. Rendered keyboard/focus, screen reader, long-text/locales, device and original #499/#124 acceptance remain unverified.
