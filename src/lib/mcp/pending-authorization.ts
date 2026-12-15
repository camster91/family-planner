/**
 * The AI app's sign-in request, carried from GET /api/mcp/oauth/authorize to
 * the consent page in a short-lived, HMAC-signed, httpOnly cookie. A cookie
 * (rather than query parameters) survives the trip through /login, whose
 * redirect keeps only the path.
 *
 * The cookie holds no secret and grants nothing by itself: the consent page
 * still needs a signed-in parent to press Allow, and the client/redirect URI
 * are re-checked against the registered client when the code is issued.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getJwtSecret } from '@/lib/auth'

export const PENDING_COOKIE = 'mcp_authorize'
export const PENDING_TTL_MS = 15 * 60 * 1000

export interface PendingAuthorization {
  clientId: string
  redirectUri: string
  codeChallenge: string
  state: string | null
  resource: string | null
  expiresAt: number
}

function key(): Buffer {
  return createHmac('sha256', getJwtSecret()).update('herewoven:mcp-authorize:v1').digest()
}

function mac(payload: string): string {
  return createHmac('sha256', key()).update(payload).digest('base64url')
}

export function sealPendingAuthorization(value: Omit<PendingAuthorization, 'expiresAt'>, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ ...value, expiresAt: now + PENDING_TTL_MS })).toString('base64url')
  return `${payload}.${mac(payload)}`
}

export function openPendingAuthorization(raw: string | undefined | null, now = Date.now()): PendingAuthorization | null {
  if (!raw || raw.length > 8192) return null
  const dot = raw.indexOf('.')
  if (dot <= 0) return null
  const payload = raw.slice(0, dot)
  const given = Buffer.from(raw.slice(dot + 1))
  const expected = Buffer.from(mac(payload))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as PendingAuthorization
    if (
      typeof value.clientId !== 'string' ||
      typeof value.redirectUri !== 'string' ||
      typeof value.codeChallenge !== 'string' ||
      typeof value.expiresAt !== 'number' ||
      value.expiresAt <= now
    ) {
      return null
    }
    return {
      clientId: value.clientId,
      redirectUri: value.redirectUri,
      codeChallenge: value.codeChallenge,
      state: typeof value.state === 'string' ? value.state : null,
      resource: typeof value.resource === 'string' ? value.resource : null,
      expiresAt: value.expiresAt,
    }
  } catch {
    return null
  }
}

/** Build the redirect back to the AI app, with code or error, plus state. */
export function clientRedirect(pending: Pick<PendingAuthorization, 'redirectUri' | 'state'>, params: Record<string, string>): string {
  const url = new URL(pending.redirectUri)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  if (pending.state !== null) url.searchParams.set('state', pending.state)
  return url.toString()
}
