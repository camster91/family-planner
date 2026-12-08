/**
 * Jest-only stand-in for `ky` (ESM-only). @prisma/adapter-d1 requires it at
 * load time for its HTTP mode (CLOUDFLARE_D1_TOKEN), which the app never uses:
 * withD1ReadClient always passes the Worker binding. Any HTTP call fails loudly.
 */
function refuse() {
  throw new Error("ky is unavailable in Jest: @prisma/adapter-d1 HTTP mode is not supported");
}
const ky = Object.assign(refuse, { create: refuse, extend: refuse });
module.exports = ky;
module.exports.default = ky;
