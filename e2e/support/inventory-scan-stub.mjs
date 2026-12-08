/** Loaded only by the explicitly opted-in, prebuilt, isolated E2E server. */
import stub from "./inventory-scan-stub.cjs";
if (
  process.env.E2E_INVENTORY_SCAN_STUB !== "1" ||
  process.env.E2E_ALLOW_INVENTORY_SCAN_STUB !== "1" ||
  process.env.E2E_SKIP_BUILD !== "1"
)
  throw new Error(
    "Synthetic inventory scan requires an explicitly opted-in prebuilt E2E server",
  );
// Only the E2E server's disposable local D1 (e2e/support/serve.mjs).
if (
  process.env.HEREWOVEN_STORAGE !== "d1" ||
  process.env.E2E_ALLOW_D1_BRIDGE !== "1" ||
  !process.env.HEREWOVEN_LOCAL_D1_CONFIG
)
  throw new Error(
    "Synthetic inventory scan requires the E2E server's local D1",
  );
// The Playwright server env already blanks any inherited real provider key.
if (process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY)
  throw new Error(
    "Synthetic inventory scan refuses an existing provider configuration",
  );
process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY = stub.SYNTHETIC_SCAN_KEY;
globalThis.fetch = stub.createInventoryScanStub(globalThis.fetch);
