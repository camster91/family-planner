/**
 * Public entry point for deterministic dev/test fixtures (#154).
 *
 * API/E2E tests import ids, emails and the fake password from here, e.g.
 *   import { FIXTURE_IDS, FIXTURE_EMAILS, FIXTURE_PASSWORD } from '@/lib/fixtures'
 *
 * `npm run dev` seeds them into local D1 (scripts/cloudflare/local-dev.mjs);
 * the E2E server seeds them on every start. See docs/testing/TEST_DATA.md.
 */
export * from './dataset'
export * from './guard'
