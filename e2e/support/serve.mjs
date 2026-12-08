#!/usr/bin/env node
// Starts the production Next.js server for Playwright (#155).
//
// playwright.config.ts runs this as its `webServer` command. It:
//   1. runs `npm run build` unless E2E_SKIP_BUILD=1 (CI builds in its own step);
//   2. on D1 (HEREWOVEN_STORAGE=d1, the default): wipes the E2E local D1/R2
//      state, applies database/cloudflare migrations and seeds the fixture
//      households at the anchor (scripts/cloudflare/local-dev.mjs reset), then
//      starts the local password-compute Worker (local-dev.mjs compute);
//   3. starts `next start` on E2E_PORT with the E2E server clock shim preloaded
//      (e2e/support/server-clock.cjs), so server-rendered "today/upcoming"
//      windows line up with the fixture anchor, and on D1 the local binding +
//      SQL bridge (e2e/support/d1-bridge.cjs) that e2e/support/db.ts talks to.
//
// Every server start gets fresh D1 state, so each Playwright run starts from
// the canonical fixtures. State lives in .wrangler/e2e (gitignored); on
// Windows with a long checkout path set E2E_D1_STATE to a short folder.
//
// The shim is added to NODE_OPTIONS for the server process only, never for the
// build, so nothing time-shifted is baked into build output.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const port = process.env.E2E_PORT || "3100";
const inventoryScanStub = process.env.E2E_INVENTORY_SCAN_STUB === "1";
const settingsQa = Boolean(process.env.E2E_SETTINGS_QA);
if (settingsQa && (inventoryScanStub || process.env.E2E_SKIP_BUILD !== "1")) {
  throw new Error(
    "Settings QA requires a separate prebuilt server without inventory transport",
  );
}
if (inventoryScanStub && process.env.E2E_SKIP_BUILD !== "1") {
  throw new Error(
    "Synthetic inventory scan is server-only; compile exact source separately first",
  );
}

if (process.env.E2E_SKIP_BUILD !== "1") {
  const build = spawnSync("npm", ["run", "build"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, SKIP_ENV_VALIDATION: "true" },
  });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const d1 = (process.env.HEREWOVEN_STORAGE || "d1") === "d1";
const children = [];
const d1Env = {};
if (d1) {
  const state = path.resolve(
    root,
    process.env.E2E_D1_STATE || path.join(".wrangler", "e2e"),
  );
  const localDev = [
    "--experimental-strip-types",
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--disable-warning=ExperimentalWarning",
    path.join(root, "scripts", "cloudflare", "local-dev.mjs"),
  ];
  // The local-dev script itself must not get the server-only preloads.
  // A dev registry inside the state folder: `reset` wipes it, so a
  // password-compute Worker killed with an earlier server (Playwright kills
  // the whole process group) never leaves a stale entry the app would use.
  const registry = path.join(state, "registry");
  const localEnv = {
    ...process.env,
    HEREWOVEN_LOCAL_D1_STATE: state,
    WRANGLER_REGISTRY_PATH: registry,
  };
  delete localEnv.NODE_OPTIONS;
  const anchor = process.env.E2E_SERVER_NOW;
  const reset = spawnSync(
    process.execPath,
    [
      ...localDev,
      "reset",
      "--port",
      port,
      "--no-vars",
      ...(anchor ? ["--anchor", anchor] : []),
    ],
    { cwd: root, stdio: "inherit", env: localEnv },
  );
  if (reset.status !== 0) process.exit(reset.status ?? 1);

  const compute = spawn(process.execPath, [...localDev, "compute"], {
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
    env: localEnv,
  });
  children.push(compute);
  await new Promise((resolve, reject) => {
    compute.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      if (String(chunk).includes("password-compute Worker ready")) resolve();
    });
    compute.on("exit", (code) =>
      reject(new Error(`password-compute Worker exited (${code})`)),
    );
  });
  Object.assign(d1Env, {
    HEREWOVEN_STORAGE: "d1",
    HEREWOVEN_LOCAL_D1_CONFIG: path.join(state, "wrangler.local-dev.json"),
    HEREWOVEN_LOCAL_D1_PERSIST: path.join(state, "state", "v3"),
    E2E_ALLOW_D1_BRIDGE: "1",
    WRANGLER_REGISTRY_PATH: registry,
    WRANGLER_SEND_METRICS: "false",
  });
}

const shim = path.join(root, "e2e", "support", "server-clock.cjs");
const bridge = path.join(root, "e2e", "support", "d1-bridge.cjs");
const nodeOptions = [
  process.env.NODE_OPTIONS,
  `--require ${JSON.stringify(shim)}`,
  ...(d1 ? [`--require ${JSON.stringify(bridge)}`] : []),
]
  .filter(Boolean)
  .join(" ");

const server = spawn(
  process.execPath,
  [
    ...(inventoryScanStub || settingsQa
      ? [
          "--experimental-strip-types",
          "--disable-warning=ExperimentalWarning",
          "--import",
          pathToFileURL(
            path.join(
              root,
              "e2e",
              "support",
              settingsQa ? "settings-qa.mjs" : "inventory-scan-stub.mjs",
            ),
          ).href,
        ]
      : []),
    path.join(root, "node_modules", "next", "dist", "bin", "next"),
    "start",
    "-p",
    port,
  ],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      ...d1Env,
      NODE_OPTIONS: nodeOptions,
      E2E_ALLOW_SERVER_CLOCK: "1",
      ...(inventoryScanStub ? { E2E_ALLOW_INVENTORY_SCAN_STUB: "1" } : {}),
      ...(settingsQa ? { E2E_ALLOW_SETTINGS_QA: "1" } : {}),
    },
  },
);

const stopChildren = () => {
  for (const child of children) {
    if (child.exitCode !== null) continue;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else child.kill("SIGTERM");
  }
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopChildren();
    server.kill(signal);
  });
}
server.on("exit", (code, signal) => {
  stopChildren();
  process.exit(code ?? (signal ? 1 : 0));
});
