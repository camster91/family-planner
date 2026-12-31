# Google Play listing draft

Draft for #138, prepared 2026-12-07 from the code on `main` at `2a3f2a55`.
Nothing here is submitted. Cameron owns the Play Console account, the signing
key, every form answer and the publish step (`AGENTS.md`, "Approval
boundaries"). Re-check every answer against the exact release candidate before
pasting it into Play Console: `PLAY_STORE_READINESS.md` says policy forms must
come from actual behaviour, not roadmap intent.

Package: `com.ashbi.familyplanner` (`android/app/build.gradle`, never changes).
The Android shell loads `https://family.ashbi.ca` (`capacitor.config.ts`
`server.url`); the public site is `https://herewoven.com`
(`wrangler.jsonc` `NEXT_PUBLIC_APP_URL`).

## 1. Store listing text

Character limits: title 30, short description 80, full description 4000.
Counts below were checked with a script on this file's text.

### English (en-US)

**App name** (9): `Herewoven`

Optional longer title if Cameron wants the search words (27):
`Herewoven: Family Organizer`

**Short description** (76):

> Chores, calendar, lists and meals for the whole family, on phone and fridge.

**Full description** (1,682):

```text
Herewoven is a shared place for the everyday work of home. Everyday life, held together.

One calm board shows today for the whole household: who has which chore, what is on the calendar, what is for dinner and what is on the shopping list. Use it on your phone, or put a tablet on the fridge so everyone can see the day at a glance.

TODAY
• One page for the day: events, chores, dinner and groceries.
• Fridge mode: a large, easy-to-read board for a wall or kitchen tablet.

CHORES THAT KIDS CAN DO
• Assign chores to anyone, with repeats and taking turns.
• Kids get a simple view of today's missions, with points and levels if you turn them on.
• Parents can check finished chores before points count.
• Children can be added by name. They do not need an email address or their own phone.

ONE FAMILY CALENDAR
• Day, week, month and agenda views for the whole household.
• Optional sync with a Google or Outlook calendar you choose.

LISTS AND GROCERIES
• Shopping lists, to-dos and packing lists that everyone can edit.
• Grocery items sorted by store section.

MEALS
• Plan breakfast, lunch and dinner for the week.
• Keep your recipes and turn a meal plan into a shopping list.

MORE WHEN YOU WANT IT
Turn on only what your family needs: rewards, family chat, pinned notes, birthdays, pickups, allowance, a babysitter page, emergency info, sick days, and food inventory.

PRIVATE BY DEFAULT
• No ads. We do not sell your information.
• Your household's information is only shown to members of your household.
• Parents choose what the shared fridge tablet can show.
• Download your data or delete your account at any time in Settings.

Herewoven works in English and Spanish.
```

### Spanish (es-419; reuse for es-US and es-ES unless Cameron wants a Spain variant)

The app's own Spanish uses "modo frigorífico" and "tareas" (see `src/i18n`).
The listing keeps the same words so the store matches the app.

**Nombre** (9): `Herewoven`

Título largo opcional (26): `Herewoven: Agenda familiar`

**Descripción breve** (77):

> Tareas, calendario, listas y comidas para la familia, en móvil y frigorífico.

**Descripción completa** (1,840):

```text
Herewoven es un lugar compartido para el trabajo de cada día en casa.

Un tablero tranquilo muestra el día de toda la familia: quién tiene cada tarea, qué hay en el calendario, qué se cena y qué falta en la lista de la compra. Úsalo en el móvil o pon una tableta en el frigorífico para que todos vean el día de un vistazo.

HOY
• Una sola página para el día: eventos, tareas, cena y compras.
• Modo frigorífico: un tablero grande y fácil de leer para una tableta en la pared o en la cocina.

TAREAS QUE LOS NIÑOS PUEDEN HACER
• Asigna tareas a cualquiera, con repeticiones y turnos.
• Los niños ven sus misiones del día de forma sencilla, con puntos y niveles si los activas.
• Los padres pueden revisar las tareas terminadas antes de que cuenten los puntos.
• Puedes añadir a los niños solo con su nombre. No necesitan correo electrónico ni teléfono propio.

UN SOLO CALENDARIO FAMILIAR
• Vistas de día, semana, mes y agenda para toda la familia.
• Sincronización opcional con el calendario de Google u Outlook que elijas.

LISTAS Y COMPRAS
• Listas de la compra, de pendientes y de equipaje que todos pueden editar.
• Productos ordenados por sección de la tienda.

COMIDAS
• Planifica desayuno, comida y cena de la semana.
• Guarda tus recetas y convierte el menú en una lista de la compra.

MÁS, CUANDO LO NECESITES
Activa solo lo que tu familia necesita: recompensas, chat familiar, notas, cumpleaños, recogidas, paga, una página para la niñera, información de emergencia, días de enfermedad e inventario de comida.

PRIVADO POR DEFECTO
• Sin anuncios. No vendemos tu información.
• La información de tu hogar solo la ven los miembros de tu hogar.
• Los padres eligen qué puede mostrar la tableta compartida del frigorífico.
• Descarga tus datos o elimina tu cuenta cuando quieras en Ajustes.

Herewoven funciona en inglés y en español.
```

Wording rules followed: features listed are on in production today or are
household toggles in `src/lib/features.ts`. AI features, weather, iCloud sync
and barcode lookup are left out of the listing because they are off or gated
in production (see section 4). Add them only when they are on for real users.

### Other listing fields

| Field | Draft | Owner check |
|---|---|---|
| App category | **Parenting** (alternative: Productivity) | Parenting puts it next to family organizers; Productivity is broader. Either is allowed. |
| Tags | Family, Calendar, To-do list, Shopping list (pick from Play's list) | Choose in Console |
| Contact email | `privacy@ashbi.ca` is the only address in the app (`src/app/privacy/page.tsx`). A `support@` address is better for the public listing | Decide which address is public |
| Website | `https://herewoven.com` | Confirm it is live |
| Privacy policy URL | `https://herewoven.com/privacy` (`src/app/privacy/page.tsx`) | Must be public, not behind sign-in, and match the Data Safety answers (fix the mismatches in section 4 first) |
| Account deletion URL (Data Safety asks for it) | `https://herewoven.com/privacy#your-choices` explains in-app deletion and the email route | Play wants a web page where someone can ask for deletion without the app. The privacy section plus the email address satisfies that; a dedicated `/delete-account` page would be clearer |
| Feature graphic (1024 x 500) | `design/store/play-feature-1024x500.png` (approved logo and woven graphic) | Look at it before upload |
| App icon (512 x 512) | `design/store/play-icon-512.png` | Same woven H as `android/app/src/main/res/mipmap-*` |
| Screenshots | `npm run play:screenshots` (section 2) | Review every image before upload |

## 2. Screenshots

`scripts/play-store/screenshots.ts` (`npm run play:screenshots`) signs in as the
synthetic fixture parent and child of "Fixture Family A"
(`src/lib/fixtures/dataset.ts`, the same data as E2E and `dev:d1`) and saves
the key screens. It refuses any base URL that is not a local host, so the
fixture password can never be sent to a real deployment.

```bash
# terminal 1 (Windows with a long checkout path: set HEREWOVEN_LOCAL_D1_STATE
# to a short folder first, e.g. %TEMP%\hwd1, see SETUP.md "Local D1")
npm run dev:d1
# terminal 2
npm run play:screenshots                 # English
npm run play:screenshots -- --locale es  # Spanish app language
```

Output goes to `play-store-screenshots/<locale>/<device>/` (gitignored).

| Device | Size (px) | Screens |
|---|---|---|
| phone | 1080 x 1920 (9:16) | today, calendar, chores (parent), chores (kid), lists, meals |
| tablet7 | 1080 x 1920 portrait; fridge 1920 x 1080 | the same six, plus fridge mode |
| tablet10 | 2560 x 1440 landscape (fridge too) | the same six, plus fridge mode |

All sizes are exact 16:9 or 9:16 with every side at least 1080 px, which fits
Play's phone and 7"/10" tablet rules. Run on 2026-12-07 against `npm run
dev:d1` on Windows (installed Chrome; Playwright's Chromium was not
installed, so the script fell back to the `chrome` channel): 20 images per
language, all at the expected sizes.

Before upload:
- The fixture names read "Avery Fixture-A", "Fixture Family A (busy)" and
  similar. They are clearly fake, which is correct for the repo; Cameron may
  prefer nicer made-up demo names for the store. Change them in a separate
  demo fixture, never with real people.
- Spanish screenshots show the app in Spanish but the fixture content (chore
  titles, events) stays English. A Spanish demo dataset would fix that.
- Fixture dates are anchored to the day `dev:d1` first seeded. Reseed
  (`npm run dev:d1 -- --reseed`) on the day you capture.
- Play also allows a 7"/10" image set to be reused from the same files; the
  phone set is required, tablet sets are needed for the app to be featured on
  tablets.

## 3. Content rating (IARC questionnaire) draft

Category to choose: **"All other app types"** (not a game, not a store, not a
news app). Expected result: Everyone / PEGI 3 / USK 0, with a "Users Interact"
notice when Family chat exists.

| Question | Answer | Why (code) |
|---|---|---|
| Violence, blood, fear, sexuality, nudity, crude humour, profanity | No | No such content is shipped; all content is household-made |
| Controlled substances (drugs, alcohol, tobacco) | No | Medications in "Sick days & meds" are household records, not depictions or promotion |
| Gambling or simulated gambling | No | Points/rewards are household chore points, no money, no chance (`src/lib/features.ts` `gamification`, `rewards`) |
| Does the app let users interact or exchange content? | **Yes** | Family chat (`src/app/api/messages`), shared lists, notes, photos. Limited to members of the same household who were invited by a parent |
| Can users share content with people outside the app? | Yes, user-initiated only | Babysitter share link (`src/app/handoff`), calendar feed link (`/api/calendar/feed`), Android share sheet (`@capacitor/share`) |
| Does the app share the user's current physical location with other users? | **No** | The app never reads device location (no `ACCESS_*_LOCATION` permission in `android/app/src/main/AndroidManifest.xml`, no `navigator.geolocation` in `src`). Saved places are typed addresses |
| Digital purchases | No | No in-app billing library, no store purchases |
| Unrestricted internet / web browser | No | The WebView only opens the app's own origin (`capacitor.config.ts` `allowNavigation`) |
| Ads | No | No ad SDK in `package.json` or `android/app/build.gradle` |

Answer the questionnaire again whenever a new user-to-user feature ships.

## 4. Data Safety form draft

### How to read this

Play asks, for each data type: is it collected (sent off the device), is it
shared (given to a third party), is collection optional, why, and is it
processed only in memory ("ephemeral"). Data sent to a **service provider**
that processes it for us (Cloudflare, Mailgun, Anthropic under an API
contract) is "collected", not "shared". Data the user deliberately sends to a
third party of their choice (connecting their own Google/Microsoft calendar,
their own AI provider key, a sitter link) is a user-initiated transfer and is
also not "shared" under Play's rules. That is why every "Shared" answer below
is No. Cameron must confirm he accepts that reading, and that the Cloudflare,
Mailgun and Anthropic terms count as service-provider contracts.

"Prod today" means what `wrangler.jsonc` and the repo turn on. Worker secrets
are not in the repo, so anything that depends on a secret (AI keys, Mailgun,
Google/Microsoft OAuth) must be checked in the Cloudflare dashboard before
answering.

### Security section answers

| Question | Answer | Evidence |
|---|---|---|
| Is all user data encrypted in transit? | **Yes** | HTTPS-only origin (`capacitor.config.ts` `server.url` https, no `cleartext`), `android:usesCleartextTraffic="false"` (`AndroidManifest.xml`), checked by `CapacitorConfigSecurityTest` and `AppIdentityInstrumentedTest`; server calls to providers use https endpoints (`src/lib/mail.ts`, `src/lib/calendar-sync/*.ts`, `src/lib/ai/claude.ts`) |
| Can users ask for their data to be deleted? | **Yes** | In-app: Settings, Privacy & data, Delete Account / delete household (`src/app/api/users/route.ts` `DELETE`, `src/lib/account-deletion.ts`, `src/lib/cloudflare/account-deletion.ts`, `docs/product/ACCOUNT_DELETION.md`). Outside the app: email `privacy@ashbi.ca` (privacy page "Contact") |
| Account deletion URL | `https://herewoven.com/privacy#your-choices` (see section 1) | |
| Committed to Play Families policy | Only if Cameron picks a child age group (section 5) | |
| Independent security review | No | None done |

Notes for the deletion answer: deleting one account keeps things that person
added for the household (events, lists, meals, photos) with the household,
which the privacy page says. Deleting the household removes everything.
Database recovery copies can keep deleted data for up to about five weeks
(privacy page "Recovery copies").

### Data types

Key: **Coll.** collected, **Opt.** optional for the user, **Eph.** processed
only in memory. Purposes use Play's names: App functionality (AF), Account
management (AM), Analytics (An), Developer communications (DC), Fraud
prevention/security (Sec).

#### Personal info

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Name | Yes | No | No (account name; children can be name-only profiles) | AF, AM | No | Yes | `prisma/schema.prisma` `User.name`, `HouseholdMember`; `src/app/api/auth/register/route.ts`; `src/app/api/family/members` |
| Email address | Yes | No | No for the account owner; children need none (`docs/product/HOUSEHOLD_ONBOARDING.md`) | AF, AM, DC (account emails only, no marketing) | No | Yes | `User.email`; `src/lib/mail.ts` (Mailgun gets address, name, message); `FamilyInvite.email` |
| User IDs | Yes | No | No | AF, AM, Sec | No | Yes | Internal account and session ids (`User.id`, JWT session, `src/lib/api-auth.ts`) |
| Address | Yes | No | Yes (Locations, Emergency card, Babysitter page, Pickups; all household toggles) | AF | No | Yes | `FamilyLocation.address`, `EmergencyContact`, `Handoff` (`prisma/schema.prisma`); `src/app/api/locations`, `src/app/api/emergency-contacts`, `src/app/api/handoff` |
| Phone number | Yes | No | Yes (emergency contacts, doctor/dentist phone, sitter page) | AF | No | Yes | `EmergencyContact.doctor_phone` etc.; `src/app/api/emergency-contacts` |
| Race, political, religious, sexual orientation | No | | | | | | Not collected |
| Other info | Yes | No | Yes (age of a member, birthdays/anniversaries, relationship on the emergency card) | AF | No | Yes | `User.age`, `Anniversary`, `EmergencyContact.relationship` |

#### Financial info

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| User payment info | No | | | | | | No payments in the app |
| Purchase history | No | | | | | | No store purchases. Budget entries are typed by the user; declared below |
| Credit score | No | | | | | | |
| Other financial info | Yes | No | Yes (Budget and Allowance & IOUs are off for new households) | AF | No | Yes | `Transaction`, `BudgetCategory`, `Allowance`, `FinancialArchiveRecord`; `src/app/api/budget`, `src/app/api/allowance`; `src/lib/features.ts` |

#### Health and fitness

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Health info | Yes | No | Yes (Emergency card: blood type, allergies, medications, conditions; Sick days & meds: temperature, medicines) | AF | No | Yes | `EmergencyContact.blood_type/allergies/medications/medical_conditions`, `SickDay`, `Medication`; `src/app/api/emergency-contacts`, `src/app/api/sick-days`, `src/app/api/medications`. "Emergency contacts" is **on by default** for new households (`src/lib/features.ts`), entering anything is still optional |
| Fitness info | No | | | | | | |

#### Messages

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Emails | Yes, only if event import is on | No (Anthropic is a service provider) | Yes | AF | **Yes** | n/a (not stored) | Event import sends pasted email/flyer text to Anthropic, not saved (`src/lib/event-import.ts`; off unless `EVENT_IMPORT_ANTHROPIC_API_KEY` is set). The app never reads a mailbox. Answer No if the key is not set in production |
| SMS or MMS | No | | | | | | |
| Other in-app messages | Yes | No | Yes (Family chat is off for new households) | AF | No | Yes | `Message`, `MessageAttachment`; `src/app/api/messages` |

#### Photos and videos

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Photos | Yes | No | Yes | AF | No for uploads; Yes for AI scans | Yes | Uploads (jpeg/png/webp/heic only) stored in private R2 (`src/app/api/upload/route.ts` `ALLOWED_TYPES`, `wrangler.jsonc` `UPLOADS`, `Upload` model). Fridge scan / event import photos go to Anthropic in memory only (`src/lib/inventory-scan.ts`, `src/lib/event-import.ts`); assistant photo capture goes to the household's AI connection (`src/lib/capture.ts`) |
| Videos | No | | | | | | Upload route accepts images only |

#### Audio

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Voice or sound recordings | **No** | | | | | | Voice input uses Android's on-device recognizer only; audio never leaves the device (`android/app/src/main/java/com/ashbi/familyplanner/LocalVoicePlugin.java` `createOnDeviceSpeechRecognizer`, `EXTRA_PREFER_OFFLINE`; `docs/architecture/LOCAL_VOICE.md`). The resulting text is typed input. The manifest still declares `RECORD_AUDIO`, so expect a Play question about it |
| Music, other audio | No | | | | | | |

#### Files and docs

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Files and docs | Yes, only if event import is on | No | Yes | AF | **Yes** | n/a | PDF of a flyer sent to Anthropic, not saved (`src/lib/event-import.ts`). Answer No if the key is not set |

#### Calendar

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Calendar events | Yes | No (calendar sync is a user-initiated transfer to the user's own Google/Microsoft account) | Calendar is core; connecting an outside calendar is optional | AF | No | Yes | `Event`, `EventSeries`, `CalendarConnection`, `CalendarSubscription`; `src/lib/calendar-sync/google.ts` (scopes in `GOOGLE_SCOPES`), `src/lib/calendar-sync/microsoft.ts` (`Calendars.ReadWrite`), tokens encrypted (`src/lib/calendar-sync/token-crypto.ts`); ICS subscriptions `src/app/api/calendar/subscriptions` |

#### Contacts

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Contacts | **No** | | | | | | The app has no contacts permission and never reads the phone's address book. Emergency contacts are typed in and declared under Personal info |

#### App activity

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| App interactions | Yes | No | Yes (beta usage counts are off unless a parent turns them on) | An | No | Yes (turning it off deletes them) | `BetaMetricDaily`, `src/lib/beta-metrics.ts`: daily per-household counts, no user ids. Chore completions/points are app data, declared under "Other user-generated content". Legacy page-view rows (`src/lib/legacy-analytics.ts`) are no longer written |
| In-app search history | No | | | | | | `src/app/api/search` answers queries and stores nothing (verify before submitting) |
| Installed apps | No | | | | | | |
| Other user-generated content | Yes | No | Core lists/chores/meals are the app; everything else optional | AF | No | Yes | Chores, lists, meals, recipes, notes, rewards, projects, inventory, in-app feedback reports (`src/app/api/feedback/route.ts` stores kind, title, details, page) |
| Other actions | No | | | | | | |

#### Web browsing

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Web browsing history | No | | | | | | A recipe URL the user pastes is fetched by the server and kept as the recipe source; that is user content, not browsing history |

#### App info and performance

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Crash logs | No | | | | | | No crash SDK. PostHog (`src/components/providers/posthog-provider.tsx`) starts only when `NEXT_PUBLIC_POSTHOG_KEY` is set at build time; no workflow in `.github` sets it. **If it is ever set, this whole section changes** |
| Diagnostics | No | | | | | | Server logs carry no user content (`docs/architecture/OBSERVABILITY.md`). Cloudflare's own request logs are hosting operations |
| Other app performance data | No | | | | | | |

#### Device or other IDs

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Device or other IDs | Yes | No | Yes (only a paired shared tablet) | AF, Sec | No | Yes (remove the tablet; deleted with the household) | `HouseholdDevice`, `DeviceSession` (app-made ids and a parent-chosen name; `docs/architecture/SHARED_DEVICE.md`). No Advertising ID, Android ID or IMEI is read. Login rate limits keep the client IP for minutes (`RateLimitEntry.key` "login:<ip>", `src/lib/rate-limit-db.ts`); Play does not list IP as its own type, so this is noted rather than declared |

#### Location

| Type | Coll. | Shared | Opt. | Purpose | Eph. | Deletable | Evidence |
|---|---|---|---|---|---|---|---|
| Approximate location | Yes, only if weather is on | No (Open-Meteo gets coordinates as a service; review its terms) | Yes | AF | No (stored rounded to about 1 km) | Yes | `Family.weather_latitude/longitude` rounded to 2 decimals (`prisma/schema.prisma`), `src/lib/weather/*`; server kill switch `WEATHER_ENABLED` is not set in `wrangler.jsonc`, so it is off in production unless set as a secret. Answer No while it is off |
| Precise location | No | | | | | | No location permission; saved places are typed addresses (Personal info > Address) |

### Conditional features (change answers when they turn on)

| Feature | Status in repo | Adds |
|---|---|---|
| Household AI connection (Assistant, quick capture from text/photo) | Code live; works when a parent saves their own provider key (any OpenAI-compatible endpoint, default DeepSeek; Gemini blocked by `src/lib/gemini-policy.ts`) | Text and photos sent to the provider the parent chose (`src/lib/capture.ts`). User-initiated transfer, ephemeral |
| App-managed Claude assistant | Off: `FAMILY_CLAUDE_AI_READY` is `"0"` (`wrangler.jsonc`, `src/lib/ai/flags.ts`) | Messages, photos and Today context to Anthropic, ephemeral |
| Fridge photo scan, event import | Off unless `INVENTORY_SCAN_ANTHROPIC_API_KEY` / `EVENT_IMPORT_ANTHROPIC_API_KEY` secrets are set | Photos, email text, PDFs to Anthropic, ephemeral |
| iCloud calendar sync | Off: `FAMILY_ICLOUD_CALENDAR_SYNC_READY` is `"0"` | Apple ID email + app-specific password stored encrypted (`src/lib/calendar-sync/icloud-credentials.ts`), events to Apple |
| Barcode lookup (Open Food Facts) | Off by three config gates (`DATA_INVENTORY.md` "Barcode product recognition") | The barcode number only |
| Weather | Off unless `WEATHER_ENABLED` | Approximate location (above) |
| PostHog | Off unless `NEXT_PUBLIC_POSTHOG_KEY` | Page URLs, device data, crash/diagnostics: would need a full re-answer |

### Privacy page vs code: mismatches to fix before submitting

Play reviewers compare the Data Safety form with the privacy policy, so these
need fixing (in `src/app/privacy/page.tsx`) or a conscious decision first.

1. **AI providers.** The page says only Anthropic, and only for fridge scan and
   event import. The code also has the Assistant and quick capture, which
   send text and photos to whatever AI provider a parent connects with their
   own key (`src/lib/capture.ts`, default `https://api.deepseek.com`; the
   feature list even says "Uses your AI connection", `src/lib/features.ts`),
   plus the app-managed Claude assistant and food suggestions
   (`src/app/api/assistant/route.ts`, `src/app/api/assistant/food/suggest`)
   when turned on. The page must describe the household AI connection.
2. **Health, money, addresses and phone numbers.** "What we keep" lists names,
   email, chores, events, lists, meals, messages, rewards and photos. It does
   not mention the emergency card (blood type, allergies, medications,
   conditions, doctor phone; on by default), sick days and medicines, budget
   and allowance records, saved addresses, member ages and birthdays, or
   in-app feedback reports.
3. **iCloud calendar.** The calendar section names only Google and Outlook.
   iCloud sync (stores an Apple app-specific password, encrypted) is in the
   code but gated off; add it to the page before the gate is turned on.
4. **Open Food Facts.** Barcode lookup is in the code, gated off, and not on
   the page. Same rule as iCloud.
5. **"Deleted 90 days after they were made" (old page visits).** Pruning runs
   only when someone in that household calls `POST /api/analytics/event` or
   `GET /api/activity` (`src/lib/legacy-analytics.ts`); there is no scheduled
   job. Rows of a household that never comes back stay until account or
   household deletion. Either soften the sentence or run a one-off cleanup.
6. **Mailgun tracking.** The page says open and click tracking are off. The
   code does not set it per message (`src/lib/mail.ts` sends no
   `o:tracking` options); it relies on the Mailgun domain setting
   (`docs/runbooks/TRANSACTIONAL_EMAIL.md`). Cameron should confirm the
   setting in the Mailgun dashboard, or a small code change can force
   `o:tracking=no` on every send.
7. **IP addresses.** Login/registration rate limits store the client IP in a
   short-lived row. The page mentions "short-lived security counters" only
   under deletion. Optional: say these counters use the IP address.
8. **Microphone.** The page does not mention voice input. Audio stays on the
   device, so nothing is collected, but a sentence saying so would match the
   `RECORD_AUDIO` permission Play will show.

No mismatch found for: no ads, no selling, Cloudflare D1/R2 storage, private
uploads, password hashing, beta usage counts, weather, Google/Microsoft
calendar scope, account and household deletion, data export.

## 5. Target audience and the Families policy

The app has child profiles and a kid view ("Today's missions", points,
levels), and children can use the shared fridge tablet. Play decides which
rules apply from the **target age groups** Cameron picks in Console
(App content > Target audience and content). If any group under 13 is picked,
the **Families policy** applies.

What the code already does that Families needs:
- No ads and no ad SDKs; no Advertising ID, Android ID or device location
  (`AndroidManifest.xml` has only `INTERNET` and `RECORD_AUDIO`).
- No analytics SDK running (PostHog off).
- A parent creates child profiles; children need no email
  (`docs/product/HOUSEHOLD_ONBOARDING.md`); invites are parent-only
  (`src/app/api/family/invites/route.ts` `requireParent`).
- AI features are refused for children (`canUseCapture`,
  `canUseManagedAi` in `src/lib/ai/flags.ts`, `src/lib/role-capabilities.ts`).
- Shared tablet hides parent-only data (`docs/architecture/SHARED_DEVICE.md`).
- Data export and deletion exist.

What Families would also ask of Cameron:
- A privacy policy that describes children's data accurately (fix section 4 first).
- COPPA/GDPR-K: the parent is the account holder and consents for the child.
  The page says so today ("Accounts for children under 13 must be created by
  a parent"); confirm that is the legal position you want to take.
- Family chat lets children send messages to household members. Families
  allows this inside a parent-controlled group; keep it parent-toggled (it is
  off for new households).
- Self-registration has no age question. If kids are a target group, Play may
  expect a neutral age screen before someone creates a parent account.
- `RECORD_AUDIO`: allowed, but must be asked at point of use (it is) and
  explained.
- Ongoing: every future SDK must be Families-certified or have no data
  collection.

**Decision for Cameron (pick one):**

1. **Adults only (18+).** Simplest form, no Families obligations. Risk: the kid
   view, points and missions look designed for children, so Play may say the
   app "appeals to children" and ask for changes. Screenshots should then show
   parent screens first.
2. **Adults plus children (18+ and 6-12, maybe 13-17).** *Recommended.* It is
   the honest answer for a family chore app with a kid view, and most
   Families rules are already met (above). Cost: fix the privacy page, consider
   an age question at sign-up, and keep all future SDKs Families-safe.
3. **Teens and adults (13+).** Middle ground, but does not match a product with
   name-only profiles for young children.

Also decide: the "Teacher Approved" program is optional and not needed.
