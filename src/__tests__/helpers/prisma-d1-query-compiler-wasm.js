/**
 * Jest-only loader for the generated D1 read client's query compiler.
 *
 * The client generated with `runtime = "cloudflare"` imports
 * `./query_compiler_fast_bg.wasm?module` (a Worker module import). Node's
 * CommonJS test runner cannot, so jest.config.js maps that specifier here and
 * the JS glue (`./query_compiler_fast_bg.js`, ESM) to @prisma/client's
 * CommonJS build of the same SQLite compiler.
 */
const fs = require("node:fs");
const path = require("node:path");

const file = path.join(__dirname, "../../generated/cloudflare-read/internal/query_compiler_fast_bg.wasm");
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = new WebAssembly.Module(fs.readFileSync(file));
