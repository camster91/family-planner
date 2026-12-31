# Google Play Readiness

Planning checklist for #138. Nothing here authorizes publication.

## Status (2026-12-07)
Prepared in the repo, no owner account needed:
- [x] Store text in English and Spanish, category, listing fields: [`PLAY_STORE_LISTING.md`](PLAY_STORE_LISTING.md) section 1.
- [x] Phone and 7"/10" tablet screenshots from fixture data: `npm run play:screenshots` (`scripts/play-store/screenshots.ts`), procedure in `PLAY_STORE_LISTING.md` section 2. Images are generated locally and never committed.
- [x] Content rating questionnaire answers: `PLAY_STORE_LISTING.md` section 3.
- [x] Data Safety draft with code evidence: `PLAY_STORE_LISTING.md` section 4.
- [x] Target audience / Families policy options: `PLAY_STORE_LISTING.md` section 5.
- [ ] Fix the privacy page mismatches listed in `PLAY_STORE_LISTING.md` section 4 ("Privacy page vs code") before the Data Safety form is filed.
- [x] Feature graphic (1024 x 500) and 512 x 512 icon: `design/store/`, made from the approved Woven Grove artwork.

Owner-only steps that remain (Cameron; agents must not do these):
1. **Play Console account**: create or confirm the developer account, verify identity, and accept the Developer Distribution Agreement.
2. **App signing**: create the upload key and keep its backup/recovery somewhere safe, enrol in Play App Signing, and add the `ANDROID_KEYSTORE_*` / `ANDROID_KEY_*` secrets for `apk.yml` (`docs/architecture/ANDROID.md`). Then publish Digital Asset Links for `herewoven.com` and `family.ashbi.ca` with the Play app-signing certificate fingerprint.
3. **Signed AAB**: re-enable `apk.yml` (disabled, `docs/CURRENT_STATE.md`), tag a release, and record SHA/versionCode/AAB hash.
4. **Privacy policy URL**: confirm `https://herewoven.com/privacy` is public and updated (above), choose the public support email, and confirm the account-deletion URL.
5. **Decisions**: target age groups (Families policy or adults only), category, Spanish variant(s), whether to show nicer demo names in screenshots, and whether AI/weather/iCloud/barcode features are on at launch (each one changes the Data Safety answers).
6. **Forms**: paste and confirm the store listing, content rating, Data Safety, target audience, ads (none) and app access answers. Play review needs a reviewer login: create a dedicated demo household for review; never share a real family's account.
7. **Release**: upload to the internal track first, install the Play-delivered build on a phone and a tablet, then closed testing, then the review submission and staged rollout.

## Product/package
- stable app/package ID ownership;
- versionCode/versionName policy;
- production signing ownership/recovery;
- reproducible signed AAB from exact commit;
- internal/closed/staged/production track strategy;
- server compatibility with supported installed builds;
- adaptive icon, monochrome icon, splash and notification icon.

## Android quality
- phone + tablet + resizable windows;
- portrait/landscape;
- system back/deep links;
- process death/WebView restart;
- offline/reconnect;
- battery/network discipline;
- permission requests at point of value;
- crash/ANR/vitals review;
- cold/warm start and performance budgets.

## Store assets
All assets must be original and match the real product:
- title;
- short/full descriptions;
- app icon;
- feature graphic;
- representative phone screenshots;
- representative tablet screenshots;
- optional preview video;
- support/contact links;
- privacy policy.

## Policy/data
Before submission, reconcile actual app behaviour for:
- Data Safety;
- account deletion;
- content rating;
- target audience/children/teen implications;
- permissions;
- advertising/tracking SDKs if ever added;
- third-party processors;
- user-generated content where applicable;
- testing/reviewer access.

Never answer policy forms by guessing from roadmap intent. Use `DATA_INVENTORY.md`, dependency/runtime inspection and current production/release candidate behaviour.

## Release readiness
- exact candidate passes Definition of Done;
- internal update/install path verified;
- staged rollout/halt criteria documented;
- server-side kill switches/compatibility ready;
- support/incident runbook ready;
- privacy/support pages accessible;
- release notes accurate.

## Approval boundary
Play Console changes, signing-key changes, production publication, staged rollout changes and paid store services require explicit approval.