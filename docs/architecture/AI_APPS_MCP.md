# AI apps over MCP

A parent can connect Claude, ChatGPT or any MCP client to their household and use every app feature from the AI.

## How a parent connects

1. In the AI app, add `https://herewoven.com/api/mcp`. Claude: claude.ai/customize/connectors, **+ Add**, **Add custom connector**. ChatGPT: chatgpt.com/plugins, **+**, **Add custom MCP server**. **Settings → AI apps** shows the address and these steps.
2. The AI app opens Herewoven sign-in. The parent signs in (if needed) and presses **Allow** on `/dashboard/connect-ai`.
3. Done. **Settings → AI apps** shows the address, the connected apps and a **Disconnect** button for each.

## Two addresses

| Address | Who uses it | Tools |
| --- | --- | --- |
| `/api/mcp` | A parent who pastes the address from Settings | Everything, including the catch-all tools and messages |
| `/mcp` | Claude's and ChatGPT's app directories | Named tools only: chores, calendar, lists, notes, meals, search |

The directories bar catch-all tools, so `/mcp` leaves out every tool marked `fullOnly` in `tools.ts`. It also keeps back family messages, the activity feed, the family code and members' email addresses. The address the AI app asks for (OAuth `resource`) decides the connection's `scope` (`McpDirectoryConnection`), the Allow page says which it is, and a `directory` connection gets a 401 at `/api/mcp`.

## Listing Herewoven in the app directories

Everything is on the owner's page, **Settings → Herewoven owner** (`/dashboard/settings/owner`):

- **Sample family for app reviewers** makes a made-up household with a password that is shown once and works for 90 days (`src/lib/sample-household.ts`). Its addresses end in `.invalid`, which `sendMail` never hands to the provider. It can't change its password, delete itself or invite people, and no real account can join it.
- The public guide the directories link to is `/ai-apps` (`src/app/ai-apps/page.tsx`).
- **ChatGPT domain code** is served at `/.well-known/openai-apps-challenge`.

## Pieces

| Piece | Where |
| --- | --- |
| MCP endpoints (Streamable HTTP, stateless JSON-RPC) | `src/app/api/mcp/route.ts`, `src/app/mcp/route.ts`, `src/lib/mcp/endpoint.ts`, `src/lib/mcp/server.ts` |
| Tools | `src/lib/mcp/tools.ts` |
| In-process route runner | `src/lib/mcp/dispatch.ts` |
| Endpoint catalog (generated) | `src/lib/mcp/api-routes.generated.ts` from `scripts/mcp/generate-api-routes.mjs` |
| OAuth 2.1: discovery | `src/app/.well-known/oauth-authorization-server`, `src/app/.well-known/oauth-protected-resource` |
| OAuth 2.1: register / authorize / token | `src/app/api/mcp/oauth/*` |
| Consent page | `src/app/dashboard/connect-ai` |
| Connections list / disconnect | `src/app/api/mcp/connections`, `src/app/dashboard/settings/AiAppsSettings.tsx` |
| Storage | `database/cloudflare/0030_mcp_connections.sql`, `0031_platform_settings.sql`, `src/lib/mcp/oauth-store.ts` |

## Tools

- **Named tools** for everyday jobs: read, add, change and remove chores, events, list items and meals; read and add lists and notes; `get_household` and `search`. At the full address also `get_activity`, `list_messages` and `send_message`.
- **Catch-all tools** for everything else: `list_api_endpoints` → `describe_api_endpoint` (shows the JSON Schema of the route's zod body schema) → `call_api`.

Every tool runs an existing API route handler in-process as the connected parent. Nothing re-implements a feature, so household scoping, feature gates, role rules, validation and idempotency are the route's own. Each write gets an `Idempotency-Key` unless the AI passes one.

**After adding or changing an API route**, run `node scripts/mcp/generate-api-routes.mjs`. A Jest test fails if the catalog is stale.

## Security

- **Parents only.** Consent refuses teens and children. Role, household and `token_version` are re-read on every token use, so demotion, leaving the household, or a password reset/change disconnects AI apps at once.
- OAuth 2.1 with PKCE S256 only, public clients only, dynamic client registration (rate-limited per IP). Redirect URIs must be https, or http on localhost.
- Codes (5 min, single-use; a failed exchange spends the code), access tokens (1 h) and refresh tokens (60 days, rotating) are stored as sha256 only.
- The route runner signs a 60-second session token that never leaves the worker. Callers can't set cookies, auth, host, forwarding or `x-pathname` headers.
- Blocked from AI apps (`BLOCKED` in `dispatch.ts`): `/api/auth/*`, account deletion, tablet PIN, `/api/device/*`, `/api/cron/*`, `/api/platform/*` (the owner's keys), `/api/mcp*`, calendar feed token, public share links, calendar account OAuth, binary uploads/downloads, internal analytics.
- `/api/mcp`, `/api/mcp/oauth/token` and `/api/mcp/oauth/register` are CSRF-exempt: they never read cookies. Consent and connections keep the cookie CSRF check.

Tests: `src/lib/mcp/__tests__/mcp-flow.d1.test.ts` (full flow, isolation, revocation), `src/__tests__/platform-owner.d1.test.ts` (listed address, sample household, owner's page) and `api-routes-generated.test.ts`.
