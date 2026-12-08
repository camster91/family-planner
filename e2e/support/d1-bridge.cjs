/**
 * E2E-only local D1 binding and SQL bridge for the `next start` server.
 *
 * Loaded into the E2E Next.js server only, by e2e/support/serve.mjs through
 * `NODE_OPTIONS=--require ./e2e/support/d1-bridge.cjs` (the same way as
 * server-clock.cjs). Application code never imports it and production never
 * loads it: it does nothing unless E2E_ALLOW_D1_BRIDGE=1, and then it needs
 * the local-only Wrangler config written by scripts/cloudflare/local-dev.mjs.
 *
 * It does two things in the server process:
 *
 * 1. Binds the local D1 (DB), R2 (UPLOADS) and password-compute service through
 *    Wrangler's getPlatformProxy (Miniflare, local state only) and installs
 *    them where getCloudflareContext() looks, as initOpenNextCloudflareForDev
 *    does for `npm run dev`. The HTTP server does not start listening until
 *    the bindings are ready, so Playwright's readiness probe never sees a
 *    server without its database.
 * 2. Answers `POST /__e2e/d1` from loopback with SQL run against that same DB
 *    binding (e2e/support/db.ts). Specs arrange and assert rows through the
 *    server's own Miniflare instance, so there is a single SQLite writer.
 * 3. Sends full-page HTML documents in one piece (see `sendWhole`).
 */
"use strict";

const http = require("node:http");

const LOADED = "__E2E_D1_BRIDGE_LOADED";

if (process.env.E2E_ALLOW_D1_BRIDGE === "1" && !process.env[LOADED]) {
  // Child Node processes inherit NODE_OPTIONS; only the server binds.
  process.env[LOADED] = "1";
  const configPath = process.env.HEREWOVEN_LOCAL_D1_CONFIG;
  const persist = process.env.HEREWOVEN_LOCAL_D1_PERSIST;
  if (!configPath || !persist) {
    throw new Error(
      "e2e/support/d1-bridge.cjs needs HEREWOVEN_LOCAL_D1_CONFIG and HEREWOVEN_LOCAL_D1_PERSIST",
    );
  }

  // The D1 read client's `.wasm?module` import must yield a WebAssembly.Module
  // under Node, as it does in workerd (e2e/support/wasm-module-hook.mjs).
  require("node:module").register(
    require("node:url").pathToFileURL(
      require("node:path").join(__dirname, "wasm-module-hook.mjs"),
    ),
  );

  const contextSymbol = Symbol.for("__cloudflare-context__");
  const ready = (async () => {
    const { getPlatformProxy } = require("wrangler");
    const { env, cf, ctx } = await getPlatformProxy({
      configPath,
      persist: { path: persist },
      envFiles: [],
      remoteBindings: false,
    });
    globalThis[contextSymbol] = { env, cf, ctx };
    return env;
  })();
  ready.catch((error) => {
    console.error("[e2e d1-bridge] local bindings failed:", error);
    process.exit(1);
  });

  // Only the app server (E2E_PORT) waits for the bindings and serves the
  // bridge. Miniflare's own loopback servers must listen immediately, or
  // getPlatformProxy could never finish.
  const appPort = Number(process.env.E2E_PORT);
  const appServers = new WeakSet();
  const originalListen = http.Server.prototype.listen;
  http.Server.prototype.listen = function listen(...args) {
    const first = args[0];
    const port = Number(
      typeof first === "object" && first !== null ? first.port : first,
    );
    if (!appPort || port !== appPort) return originalListen.apply(this, args);
    appServers.add(this);
    ready.then(() => originalListen.apply(this, args));
    return this;
  };

  const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

  async function run(env, body) {
    const statements = Array.isArray(body?.statements) ? body.statements : null;
    if (!statements || statements.length === 0) {
      throw new Error("expected { statements: [{ sql, params }] }");
    }
    // A write without RETURNING reports its own row count via changes(),
    // run right after it in the same batch: Miniflare's meta.changes also
    // counts rows touched by triggers, which pg's rowCount never did.
    const reads = (sql) =>
      /^\s*(select|with|pragma|explain)\b/i.test(sql) ||
      /\breturning\b/i.test(sql);
    const prepared = [];
    const plan = [];
    for (const { sql, params } of statements) {
      if (typeof sql !== "string") throw new Error("sql must be a string");
      const statement = env.DB.prepare(sql);
      prepared.push(
        Array.isArray(params) && params.length
          ? statement.bind(...params)
          : statement,
      );
      const read = reads(sql);
      if (!read) prepared.push(env.DB.prepare("SELECT changes() AS n"));
      plan.push(read);
    }
    // One statement runs alone; several run as one D1 batch (atomic).
    const results =
      prepared.length === 1
        ? [await prepared[0].all()]
        : await env.DB.batch(prepared);
    const out = [];
    let i = 0;
    for (const read of plan) {
      const r = results[i++];
      const rows = r.results ?? [];
      if (read) out.push({ results: rows, rowCount: rows.length });
      else out.push({ results: rows, rowCount: results[i++].results[0].n });
    }
    return out;
  }

  // Full-page HTML is sent in one piece. Through the local bindings a D1
  // page streams its Suspense content well after the shell, and React then
  // reveals it on a throttle (up to 300 ms after first paint), so for a moment
  // after `load` the hidden streamed copy and the rendered one are both in
  // the DOM and strict locators see two elements. Sending the document whole,
  // as a fast server effectively does, keeps the suite's locators meaningful.
  // Only document requests are buffered; RSC, API and asset responses stream.
  function sendWhole(response) {
    const write = response.write;
    const end = response.end;
    const chunks = [];
    let html = null;
    const isHtml = () =>
      (html ??= /^text\/html\b/i.test(
        String(response.getHeader("content-type") ?? ""),
      ));
    const toBuffer = (chunk, encoding) =>
      Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === "string"
          ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8")
          : Buffer.from(chunk);
    response.write = function bufferedWrite(chunk, encoding, callback) {
      if (!isHtml()) return write.apply(this, arguments);
      chunks.push(toBuffer(chunk, encoding));
      const done = typeof encoding === "function" ? encoding : callback;
      if (done) process.nextTick(done);
      return true;
    };
    response.end = function bufferedEnd(chunk, encoding, callback) {
      const data = chunk != null && typeof chunk !== "function";
      if (!isHtml() || (chunks.length === 0 && !data))
        return end.apply(this, arguments);
      if (data) chunks.push(toBuffer(chunk, encoding));
      const done = [chunk, encoding, callback].find(
        (value) => typeof value === "function",
      );
      const body = Buffer.concat(chunks);
      if (!this.headersSent) {
        this.removeHeader("transfer-encoding");
        this.setHeader("content-length", body.length);
      }
      return end.call(this, body, done);
    };
    // Next may flush headers early; that is fine, the body still goes whole.
    response.flush = () => {};
  }

  const originalEmit = http.Server.prototype.emit;
  http.Server.prototype.emit = function emit(event, request, response) {
    if (
      event === "request" &&
      appServers.has(this) &&
      request.method === "GET" &&
      /\btext\/html\b/i.test(String(request.headers.accept ?? "")) &&
      !request.headers.rsc
    ) {
      sendWhole(response);
    }
    if (
      event === "request" &&
      appServers.has(this) &&
      request.method === "POST" &&
      request.url === "/__e2e/d1"
    ) {
      if (!loopback.has(request.socket.remoteAddress)) {
        response.writeHead(403).end();
        return true;
      }
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", async () => {
        try {
          const env = await ready;
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const out = await run(env, body);
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(out));
        } catch (error) {
          response.writeHead(500, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ error: String(error?.message ?? error) }),
          );
        }
      });
      return true;
    }
    return originalEmit.call(this, event, request, response);
  };
}
