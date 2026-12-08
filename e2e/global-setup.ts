/**
 * Playwright global setup (#155).
 *
 * The E2E server runs on a disposable local D1. e2e/support/serve.mjs wipes
 * that state, applies database/cloudflare migrations and seeds the fixture
 * households at E2E_ANCHOR every time it starts, so a normal run (including
 * each CI step) begins from the canonical fixtures with empty rate-limit
 * windows and there is nothing to do here.
 *
 * With E2E_REUSE_SERVER=1 the server, and its D1 state, outlive the run. Then
 * this clears login rate-limit windows through the E2E server's SQL bridge
 * (e2e/support/db.ts) so back-to-back local runs do not hit 429. The app
 * allows 30 logins per client address per 15 minutes, 10 failures per account
 * and address, and 50 per account overall. Only `login:`, `login-fail:` and
 * `login-fail-ip:` keys are deleted. Restart the server (or run
 * `node scripts/cloudflare/local-dev.mjs reset` with the same state folder) to
 * restore rows a previous run changed.
 *
 * Set E2E_SKIP_SEED=1 to skip this (for example against a server you manage).
 */
import { db } from "./support/db";

export default async function globalSetup(): Promise<void> {
  if (process.env.E2E_SKIP_SEED === "1") return;
  if (process.env.E2E_REUSE_SERVER !== "1") return;
  await db.query(
    `DELETE FROM "RateLimitEntry" WHERE key LIKE 'login:%' OR key LIKE 'login-fail:%' OR key LIKE 'login-fail-ip:%'`,
  );
}
