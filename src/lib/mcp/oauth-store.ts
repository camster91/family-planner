/**
 * D1 repository for AI app connections (MCP OAuth). See
 * database/cloudflare/0030_mcp_connections.sql for the tables.
 *
 * Rules this file keeps:
 * - Only parents can hold a connection. The role, household and session
 *   generation are re-read from `User` on every token use, so demoting a
 *   parent, moving them out of the household, or a password reset/change
 *   disconnects their AI apps at once.
 * - Codes and tokens are random 256-bit values, stored as sha256 only.
 * - Codes are single-use, short-lived and bound to the PKCE S256 challenge,
 *   the client and the redirect URI.
 * - Refresh tokens rotate; an old refresh token stops working.
 * - A connection made for the app-directory address (`McpScope` 'directory')
 *   never works at the full address (0031_platform_settings.sql).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { D1Store } from '@/lib/cloudflare/database'

/** What a connected AI app may reach: every feature, or only the everyday tools listed in app directories. */
export type McpScope = 'full' | 'directory'

/** The scope follows the address the AI app asked to use (OAuth `resource`). */
export function scopeOfResource(resource: string | null): McpScope {
  return resource !== null && !resource.endsWith('/api/mcp') ? 'directory' : 'full'
}

export const MCP_CODE_TTL_MS = 5 * 60 * 1000
export const MCP_ACCESS_TTL_MS = 60 * 60 * 1000
export const MCP_REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000
const MAX_REDIRECT_URIS = 10
const MAX_CLIENT_NAME = 120

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function token(prefix: string): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`
}

/** PKCE S256: BASE64URL(SHA256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/
const CHALLENGE_PATTERN = /^[A-Za-z0-9\-_]{43}$/

export function isValidCodeChallenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE_PATTERN.test(value)
}

/**
 * Redirect URIs a public client may register: https anywhere, or http only on
 * a loopback host (desktop clients). No fragments, no credentials.
 */
export function isAllowedRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.hash || url.username || url.password) return false
  if (url.protocol === 'https:') return true
  if (url.protocol === 'http:') {
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  }
  return false
}

export interface McpClient {
  id: string
  name: string
  redirectUris: string[]
}

export type RegisterResult =
  | { ok: true; client: McpClient }
  | { ok: false; error: 'invalid_redirect_uri' | 'invalid_client_metadata'; description: string }

export async function registerMcpClient(
  db: D1Store,
  input: { clientName?: unknown; redirectUris?: unknown },
): Promise<RegisterResult> {
  const uris = input.redirectUris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    return { ok: false, error: 'invalid_redirect_uri', description: 'Give between 1 and 10 redirect_uris.' }
  }
  if (!uris.every(isAllowedRedirectUri)) {
    return { ok: false, error: 'invalid_redirect_uri', description: 'Redirect URIs must be https, or http on localhost.' }
  }
  const rawName = typeof input.clientName === 'string' ? input.clientName.trim() : ''
  const name = (rawName || 'AI app').slice(0, MAX_CLIENT_NAME)
  const client: McpClient = { id: `mcpc_${randomUUID()}`, name, redirectUris: [...new Set(uris as string[])] }
  await db
    .prepare('INSERT INTO "McpOAuthClient" (id, name, redirect_uris) VALUES (?1, ?2, ?3)')
    .bind(client.id, client.name, JSON.stringify(client.redirectUris))
    .run()
  return { ok: true, client }
}

export async function findMcpClient(db: D1Store, clientId: unknown): Promise<McpClient | null> {
  if (typeof clientId !== 'string' || clientId.length > 200) return null
  const row = await db
    .prepare('SELECT id, name, redirect_uris FROM "McpOAuthClient" WHERE id = ?1')
    .bind(clientId)
    .first<{ id: string; name: string; redirect_uris: string }>()
  if (!row) return null
  let redirectUris: string[] = []
  try {
    const parsed = JSON.parse(row.redirect_uris)
    if (Array.isArray(parsed)) redirectUris = parsed.filter((u): u is string => typeof u === 'string')
  } catch {
    redirectUris = []
  }
  return { id: row.id, name: row.name, redirectUris }
}

interface Authority {
  role: string
  family_id: string | null
  token_version: number
}

async function readAuthority(db: D1Store, userId: string): Promise<Authority | null> {
  return db
    .withSession('first-primary')
    .prepare('SELECT role, family_id, token_version FROM "User" WHERE id = ?1')
    .bind(userId)
    .first<Authority>()
}

export type IssueCodeResult = { ok: true; code: string } | { ok: false; error: 'not_parent' | 'no_household' | 'stale_session' }

/** Called after a signed-in parent presses Allow. */
export async function issueMcpAuthorizationCode(
  db: D1Store,
  input: {
    clientId: string
    userId: string
    tokenVersion: number
    redirectUri: string
    codeChallenge: string
    resource: string | null
    now?: number
  },
): Promise<IssueCodeResult> {
  const user = await readAuthority(db, input.userId)
  if (!user || user.token_version !== input.tokenVersion) return { ok: false, error: 'stale_session' }
  if (user.role !== 'parent') return { ok: false, error: 'not_parent' }
  if (!user.family_id) return { ok: false, error: 'no_household' }
  const now = input.now ?? Date.now()
  const code = token('hwc_')
  await db
    .prepare(
      `INSERT INTO "McpOAuthCode" (code_hash, client_id, user_id, family_id, token_version, redirect_uri, code_challenge, resource, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    )
    .bind(
      sha256Hex(code),
      input.clientId,
      input.userId,
      user.family_id,
      user.token_version,
      input.redirectUri,
      input.codeChallenge,
      input.resource,
      now + MCP_CODE_TTL_MS,
    )
    .run()
  return { ok: true, code }
}

export interface TokenSet {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

export const MCP_SCOPE = 'household'

export type ExchangeResult = { ok: true; tokens: TokenSet } | { ok: false; error: 'invalid_grant' | 'invalid_client'; description: string }

function tokenSet(access: string, refresh: string): TokenSet {
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(MCP_ACCESS_TTL_MS / 1000),
    refresh_token: refresh,
    scope: MCP_SCOPE,
  }
}

export async function exchangeMcpAuthorizationCode(
  db: D1Store,
  input: { code: unknown; clientId: unknown; redirectUri: unknown; codeVerifier: unknown; now?: number },
): Promise<ExchangeResult> {
  const now = input.now ?? Date.now()
  const invalid = (description: string): ExchangeResult => ({ ok: false, error: 'invalid_grant', description })
  if (typeof input.code !== 'string' || input.code.length > 200) return invalid('Unknown code.')
  if (typeof input.codeVerifier !== 'string' || !VERIFIER_PATTERN.test(input.codeVerifier)) return invalid('A valid code_verifier is required.')
  const primary = db.withSession('first-primary')
  const codeHash = sha256Hex(input.code)
  // Claim the code first: a code is spent even if a later check fails, so a
  // stolen code cannot be retried with guesses.
  const claim = await primary
    .prepare('UPDATE "McpOAuthCode" SET used_at = ?2 WHERE code_hash = ?1 AND used_at IS NULL AND expires_at > ?2')
    .bind(codeHash, now)
    .run()
  if (claim.meta.changes !== 1) return invalid('The code is expired or was already used.')
  const row = await primary
    .prepare('SELECT client_id, user_id, family_id, token_version, redirect_uri, code_challenge, resource FROM "McpOAuthCode" WHERE code_hash = ?1')
    .bind(codeHash)
    .first<{ client_id: string; user_id: string; family_id: string; token_version: number; redirect_uri: string; code_challenge: string; resource: string | null }>()
  if (!row) return invalid('Unknown code.')
  if (input.clientId !== row.client_id) {
    return { ok: false, error: 'invalid_client', description: 'The code was issued to another app.' }
  }
  if (input.redirectUri !== row.redirect_uri) return invalid('redirect_uri does not match.')
  if (pkceChallenge(input.codeVerifier) !== row.code_challenge) return invalid('code_verifier does not match.')
  const user = await readAuthority(db, row.user_id)
  if (!user || user.token_version !== row.token_version || user.role !== 'parent' || user.family_id !== row.family_id) {
    return invalid('This account can no longer connect AI apps.')
  }
  const access = token('hwa_')
  const refresh = token('hwr_')
  const id = randomUUID()
  const connection = primary
    .prepare(
      `INSERT INTO "McpConnection" (id, client_id, user_id, family_id, token_version, access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    )
    .bind(
      id,
      row.client_id,
      row.user_id,
      row.family_id,
      row.token_version,
      sha256Hex(access),
      now + MCP_ACCESS_TTL_MS,
      sha256Hex(refresh),
      now + MCP_REFRESH_TTL_MS,
    )
  // Together, so a directory connection never exists without its limit.
  await primary.batch(
    scopeOfResource(row.resource) === 'directory'
      ? [connection, primary.prepare('INSERT INTO "McpDirectoryConnection" (connection_id) VALUES (?1)').bind(id)]
      : [connection],
  )
  return { ok: true, tokens: tokenSet(access, refresh) }
}

export async function refreshMcpTokens(
  db: D1Store,
  input: { refreshToken: unknown; clientId: unknown; now?: number },
): Promise<ExchangeResult> {
  const now = input.now ?? Date.now()
  const invalid: ExchangeResult = { ok: false, error: 'invalid_grant', description: 'The refresh token is not valid.' }
  if (typeof input.refreshToken !== 'string' || input.refreshToken.length > 200) return invalid
  const primary = db.withSession('first-primary')
  const row = await primary
    .prepare(
      `SELECT id, client_id, user_id, family_id, token_version FROM "McpConnection"
       WHERE refresh_token_hash = ?1 AND revoked_at IS NULL AND refresh_expires_at > ?2`,
    )
    .bind(sha256Hex(input.refreshToken), now)
    .first<{ id: string; client_id: string; user_id: string; family_id: string; token_version: number }>()
  if (!row) return invalid
  if (input.clientId !== row.client_id) return invalid
  const user = await readAuthority(db, row.user_id)
  if (!user || user.token_version !== row.token_version || user.role !== 'parent' || user.family_id !== row.family_id) {
    await primary.prepare('UPDATE "McpConnection" SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL').bind(row.id, now).run()
    return invalid
  }
  const access = token('hwa_')
  const refresh = token('hwr_')
  // Rotate in one guarded write: a concurrent refresh with the same token
  // loses (0 changes) instead of minting a second pair.
  const rotated = await primary
    .prepare(
      `UPDATE "McpConnection" SET access_token_hash = ?3, access_expires_at = ?4, refresh_token_hash = ?5, refresh_expires_at = ?6
       WHERE id = ?1 AND refresh_token_hash = ?2 AND revoked_at IS NULL`,
    )
    .bind(row.id, sha256Hex(input.refreshToken), sha256Hex(access), now + MCP_ACCESS_TTL_MS, sha256Hex(refresh), now + MCP_REFRESH_TTL_MS)
    .run()
  if (rotated.meta.changes !== 1) return invalid
  return { ok: true, tokens: tokenSet(access, refresh) }
}

export interface McpActor {
  connectionId: string
  userId: string
  email: string
  familyId: string
  tokenVersion: number
  scope: McpScope
}

/** Resolve a Bearer access token to its parent, or null. */
export async function resolveMcpAccessToken(db: D1Store, accessToken: string, now = Date.now()): Promise<McpActor | null> {
  if (!accessToken.startsWith('hwa_') || accessToken.length > 200) return null
  const primary = db.withSession('first-primary')
  const row = await primary
    .prepare(
      `SELECT c.id, c.user_id, c.family_id, c.token_version, c.last_used_at, d.connection_id IS NOT NULL AS directory, u.email, u.role, u.family_id AS user_family_id, u.token_version AS user_token_version
       FROM "McpConnection" c JOIN "User" u ON u.id = c.user_id
       LEFT JOIN "McpDirectoryConnection" d ON d.connection_id = c.id
       WHERE c.access_token_hash = ?1 AND c.revoked_at IS NULL AND c.access_expires_at > ?2`,
    )
    .bind(sha256Hex(accessToken), now)
    .first<{
      id: string
      user_id: string
      family_id: string
      token_version: number
      last_used_at: number | null
      directory: number
      email: string
      role: string
      user_family_id: string | null
      user_token_version: number
    }>()
  if (!row) return null
  if (row.role !== 'parent' || row.user_family_id !== row.family_id || row.user_token_version !== row.token_version) return null
  // Coarse "last used" (at most once a minute) so the settings list is useful
  // without a write on every call.
  if (row.last_used_at === null || now - row.last_used_at > 60_000) {
    await primary.prepare('UPDATE "McpConnection" SET last_used_at = ?2 WHERE id = ?1').bind(row.id, now).run()
  }
  return { connectionId: row.id, userId: row.user_id, email: row.email, familyId: row.family_id, tokenVersion: row.token_version, scope: row.directory ? 'directory' : 'full' }
}

export interface McpConnectionView {
  id: string
  appName: string
  connectedAt: number
  lastUsedAt: number | null
}

/** The signed-in parent's own live connections. */
export async function listMcpConnections(db: D1Store, userId: string, now = Date.now()): Promise<McpConnectionView[]> {
  const result = await db
    .prepare(
      `SELECT c.id, k.name, c.created_at, c.last_used_at FROM "McpConnection" c JOIN "McpOAuthClient" k ON k.id = c.client_id
       WHERE c.user_id = ?1 AND c.revoked_at IS NULL AND c.refresh_expires_at > ?2 ORDER BY c.created_at DESC LIMIT 50`,
    )
    .bind(userId, now)
    .all<{ id: string; name: string; created_at: number; last_used_at: number | null }>()
  return result.results.map((r) => ({ id: r.id, appName: r.name, connectedAt: r.created_at, lastUsedAt: r.last_used_at }))
}

/** Disconnect one of the caller's own connections. Returns false if not theirs. */
export async function revokeMcpConnection(db: D1Store, userId: string, connectionId: string, now = Date.now()): Promise<boolean> {
  const result = await db
    .prepare('UPDATE "McpConnection" SET revoked_at = ?3 WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL')
    .bind(connectionId, userId, now)
    .run()
  return result.meta.changes === 1
}
