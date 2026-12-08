/**
 * Jest-only boundary for the Worker request-context package.
 *
 * @opennextjs/cloudflare is an ESM Worker runtime dependency. Loading it
 * through ts-jest's CommonJS test runner makes Node parse its ESM entrypoint
 * as CommonJS. Tests that need a context either provide an explicit
 * `jest.mock('@opennextjs/cloudflare', ...)` or install one through the D1
 * harness (`useD1()` in d1-harness.ts, which sets the env below). The
 * fail-closed default keeps a test from accidentally depending on an ambient
 * production context.
 */
const ENV_KEY = Symbol.for("herewoven.jest.cloudflareEnv");

module.exports = {
  getCloudflareContext() {
    const env = globalThis[ENV_KEY];
    if (env) return { env, ctx: { waitUntil() {}, passThroughOnException() {} }, cf: undefined };
    throw new Error(
      "Cloudflare request context is unavailable in Jest; mock @opennextjs/cloudflare explicitly or use useD1()",
    );
  },
};
