# CI and Release Workflow Map

**Release route reconciled:** 2026-10-07. Older workflow/configuration observations remain dated below.
**Default branch:** `main` (GitHub repository metadata read on 2026-10-25; no setting changed). It was renamed from `master` on 2026-10-01.

## Current candidate boundary — 2026-10-25

The recovered issue-followthrough candidate is local, unpushed, unverified and unreleased; use CURRENT_STATE.md and programme issue #128 for exact source identity. Cameron's latest instruction defers QA/tests/builds/browser/CI/database/migration work and deployment; the current pass also leaves push/merge/publish/activation untouched. Historical merge/automatic-deployment approval below does not authorize this candidate. No current production, provider, scheduler, native/store or infrastructure state was observed or changed by this documentation reconciliation.

`verify:app` and `scripts/check-local.mjs` remain authored local app-check entry points, not proof that the complete candidate pipeline has run or passed. Their local app subset does not establish hosted artifact identity, the full migration/restore/old-client matrix, browser/accessibility/device acceptance or release approval. The separate existing workflows/gates below remain applicable when QA is resumed; none is dispatched here. #145's full reproducible-gate, actionable-output, identity/promotion, rollback, native-compatibility and protected-secret criteria remain open.

## Production route

Production runs on Cloudflare Workers with D1 and private R2
(`docs/architecture/CLOUDFLARE_RUNTIME.md`). Every pull request and main push
builds the production Worker in CI without deploying it (#672). Deployment is a
separate owner action; a passing build or a merge is not deployment approval.

The earlier Coolify/VPS route, its Docker image, the SSH `Release to VPS`
transport, the checked-image jobs and the host backup timer were removed on
2026-12-07 at the owner's direction. Their history stays in `docs/archive/`
and the dated records below.

## Database in CI (2026-12-08)

No workflow runs PostgreSQL. There is no Postgres service, `scripts/migrate.js`
run, schema-diff, fixture-seed or Postgres Jest step.

- `release.yml`, Build & Test: Prisma generate and validate (the schema is
  only the type source for the D1 read client), typecheck, lint, format
  check, Jest unit suites, then the `*.d1.test.ts` suites on the in-memory
  D1 harness (`src/__tests__/helpers/d1-harness.ts`, the real
  `database/cloudflare/` migrations on `node:sqlite`), then the D1 schema
  and identity smokes and the dependency audit. Since 2026-12-08 these run
  as parallel jobs (`Scan for secrets`, `Typecheck (app and e2e)`,
  `Typecheck (tests)`, `Lint, format, D1 repositories and audit`,
  `Unit tests (1/2)`, `Unit tests (2/2)`, `D1 tests (1/2)`,
  `D1 tests (2/2)`); the final `Build & Test` job needs all of them and
  fails unless every one succeeded.
- `release.yml`, D1 read smoke (full): the D1 read smoke and the `dev:d1`
  smoke on fresh local state. The read smoke (and the list smoke,
  `scripts/cloudflare/list-smoke.mjs`, run by hand) bundle React (lucide
  icons from `src/lib/features.ts`) and build with `NODE_ENV=production`.
- `e2e.yml`: the Playwright suite on local D1 + R2. The E2E server
  (`e2e/support/serve.mjs`) resets, migrates and seeds its local D1 on
  every start. Its "Cloudflare build and bundle measurement" job builds the
  production Worker.

## Workflow ownership

### Secret scanning (#136)

The `Scan for secrets` job (one of the jobs `Build & Test` requires) runs gitleaks and fails the check on any finding:

- It scans the checked-out tree, then the commits the run adds (pull request: base..head; push: before..after), so a secret added and removed again inside a pull request still fails. The checkout uses `fetch-depth: 0` for this.
- gitleaks is built from source with the runner's Go toolchain: version pinned (`v8.30.1`, tag commit `8d1f98c7`), module content hash compared with the pinned `GITLEAKS_MODULE_SUM` and checked by the Go checksum database. No third-party action, no token, no licence key, no SARIF/report artifact, no PR comment. Output uses `--redact`, so a finding shows the rule, file, line and commit but never the value.
- Config: `.gitleaks.toml` (default rules plus one narrow allowlist for fake `Idempotency-Key` values in test files). Run it locally with `gitleaks dir . --redact --verbose`. A finding on a real credential means rotating it (owner action), not allowlisting it.

The required check name remains exactly `Build & Test`. The former duplicate `ci.yml` validation and unused `build-push.yml` GHCR publication path were removed to keep one owner for application validation and avoid publishing a second, unused release artifact.

All third-party actions in the retained workflows are pinned to full commit SHAs. Workflow-level token permissions default to read; write permissions are scoped to the specific release or automation job that needs them. Checkout does not persist the token into the repository working tree.

## Android release signing

`android/app/build.gradle` applies a release signing config only when all of `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` are set. In `apk.yml` these come from repository secrets `ANDROID_KEYSTORE_BASE64` (the base64-encoded keystore, decoded to a temporary file on the runner), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Without them the release build is unsigned, uploaded only as a workflow artifact, and the tag `release` job fails instead of publishing it. Whether these secrets exist has not been verified; creating them is an owner-controlled credential change.

## Live repository settings observed on 2026-09-24

- The GitHub Actions setting requires live verification. The PR description records it as disabled, while this document previously recorded it as enabled. (Update 2026-09-29: `release.yml` and `e2e.yml` runs on `master` through `cbef026` show Actions is enabled.)
- The repository default workflow token permission was read-only.
- Branch protection requires the strict `Build & Test` check and enforces it for administrators; required pull-request approvals are zero.
- The `production` environment has no required reviewers or deployment-branch restrictions.

Do not bypass the required `Build & Test` check; it must pass on the exact PR head before merge. This PR changes no repository settings, secrets, or production credentials.

## Release limitations

- D1 backup and restore: the disposable local export/restore rehearsal is in
  `docs/runbooks/BACKUPS.md`. It proves the procedure on seeded data, not that
  a current production export exists or restores; that check is an owner step.
- Schema *down*-migration: D1 migrations are forward-only. Rolling back means
  deploying the previous Worker against the expanded schema, or restoring an
  export.
- The Postgres import reconciliation suite was removed with Postgres
  (2026-12-08); see the retired parts of `docs/MIGRATION_REHEARSAL.md`.

## Current-head validation reconciliation (#85, 2026-10-20)

Historical. The Postgres DB gate described here was removed on 2026-12-08.

`RELEASE_VALIDATION_RECONCILIATION.md` maps the historical master issue to
current main protection and existing source. Eighteen omitted integration suites
now join the ordinary DB gate; three malformed-catalog/backfill suites run on
separate disposable service databases with canonical migration/drift checks and
cleanup. No tests were added, run or dispatched by this implementation pass.
Current policy read is not exact-candidate green evidence or a policy mutation.
