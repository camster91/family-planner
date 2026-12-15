# AI apps over MCP

A parent can connect Claude, ChatGPT or any MCP client to their household and use every app feature from the AI.

## How a parent connects

1. In the AI app, add a custom connector with the address `https://herewoven.com/api/mcp`.
2. The AI app opens Herewoven sign-in. The parent signs in (if needed) and presses **Allow** on `/dashboard/connect-ai`.
3. Done. **Settings → AI apps** shows the address, the connected apps and a **Disconnect** button for each.

## Pieces

| Piece | Where |
| --- | --- |
| MCP endpoint (Streamable HTTP, stateless JSON-RPC) | `src/app/api/mcp/route.ts`, `src/lib/mcp/server.ts` |
| Tools | `src/lib/mcp/tools.ts` |
| In-process route runner | `src/lib/mcp/dispatch.ts` |
| Endpoint catalog (generated) | `src/lib/mcp/api-routes.generated.ts` from `scripts/mcp/generate-api-routes.mjs` |
| OAuth 2.1: discovery | `src/app/.well-known/oauth-authorization-server`, `src/app/.well-known/oauth-protected-resource` |
| OAuth 2.1: register / authorize / token | `src/app/api/mcp/oauth/*` |
| Consent page | `src/app/dashboard/connect-ai` |
| Connections list / disconnect | `src/app/api/mcp/connections`, `src/app/dashboard/settings/AiAppsSettings.tsx` |
| Storage | `database/cloudflare/0030_mcp_connections.sql`, `src/lib/mcp/oauth-store.ts` |

## Tools

- **Named tools** for everyday jobs: `get_household`, `search`, `get_activity`, `list_chores`, `create_chore`, `complete_chore`, `list_events`, `create_event`, `list_lists`, `get_list_items`, `create_list`, `add_list_item`, `list_notes`, `create_note`, `list_messages`, `send_message`, `list_meals`.
- **Catch-all tools** for everything else: `list_api_endpoints` → `describe_api_endpoint` (shows the JSON Schema of the route's zod body schema) → `call_api`.

Every tool runs an existing API route handler in-process as the connected parent. Nothing re-implements a feature, so household scoping, feature gates, role rules, validation and idempotency are the route's own. Each write gets an `Idempotency-Key` unless the AI passes one.

**After adding or changing an API route**, run `node scripts/mcp/generate-api-routes.mjs`. A Jest test fails if the catalog is stale.

## Security

- **Parents only.** Consent refuses teens and children. Role, household and `token_version` are re-read on every token use, so demotion, leaving the household, or a password reset/change disconnects AI apps at once.
- OAuth 2.1 with PKCE S256 only, public clients only, dynamic client registration (rate-limited per IP). Redirect URIs must be https, or http on localhost.
- Codes (5 min, single-use; a failed exchange spends the code), access tokens (1 h) and refresh tokens (60 days, rotating) are stored as sha256 only.
- The route runner signs a 60-second session token that never leaves the worker. Callers can't set cookies, auth, host, forwarding or `x-pathname` headers.
- Blocked from AI apps (`BLOCKED` in `dispatch.ts`): `/api/auth/*`, account deletion, tablet PIN, `/api/device/*`, `/api/cron/*`, `/api/mcp*`, calendar feed token, public share links, calendar account OAuth, binary uploads/downloads, internal analytics.
- `/api/mcp`, `/api/mcp/oauth/token` and `/api/mcp/oauth/register` are CSRF-exempt: they never read cookies. Consent and connections keep the cookie CSRF check.

Tests: `src/lib/mcp/__tests__/mcp-flow.d1.test.ts` (full flow, isolation, revocation) and `api-routes-generated.test.ts`.
