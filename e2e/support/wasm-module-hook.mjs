/**
 * E2E-only Node module hook, registered by e2e/support/d1-bridge.cjs.
 *
 * The D1 read client (src/generated/cloudflare-read, `runtime = "cloudflare"`)
 * imports its query compiler as `query_compiler_fast_bg.wasm?module`, which
 * workerd answers with a compiled `WebAssembly.Module`. next.config.js turns
 * that into a native `import` of the absolute .wasm path for the Worker
 * bundle. Under `next start` (Node) the same import must also yield a
 * `WebAssembly.Module` as its default export; this hook provides exactly that
 * and nothing else.
 */
export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".wasm")) {
    return {
      format: "module",
      shortCircuit: true,
      source:
        `import { readFileSync } from "node:fs";\n` +
        `export default new WebAssembly.Module(readFileSync(new URL(${JSON.stringify(url)})));\n`,
    };
  }
  return nextLoad(url, context);
}
