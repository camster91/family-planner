import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import { randomUUID } from 'node:crypto'
import type {
  LocalPasswordComputeAdapter,
  PasswordComputeServiceBinding,
} from './cloudflare/local-password-compute'

let _jwtSecret: string | null = null

export function getJwtSecret(): string {
  if (_jwtSecret) return _jwtSecret

  const secret = process.env.JWT_SECRET
  const isNextBuild =
    process.env.NEXT_PHASE === 'phase-production-build' ||
    process.env.npm_lifecycle_event === 'build'
  if (secret) {
    if (
      process.env.NODE_ENV === 'production' &&
      !isNextBuild &&
      secret.length < 32
    ) {
      throw new Error(
        'CRITICAL: JWT_SECRET must be at least 32 characters in production.'
      )
    }
    _jwtSecret = secret
    return secret
  }

  // next build may evaluate this module without runtime secrets.
  if (isNextBuild) {
    _jwtSecret = 'BUILD_TIME_TEMPORARY_SECRET'
    return _jwtSecret
  }

  // Production runtime must have a real secret — including when
  // SKIP_ENV_VALIDATION is set for build-time validation only.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'CRITICAL: JWT_SECRET environment variable is not set. ' +
      'Authentication cannot work without a secure secret. ' +
      'Set JWT_SECRET in your deployment environment.'
    )
  }

  if (process.env.SKIP_ENV_VALIDATION === 'true') {
    _jwtSecret = 'BUILD_TIME_TEMPORARY_SECRET'
    return _jwtSecret
  }

  // Development-only fallback
  if (process.env.NODE_ENV !== 'test') {
    console.warn(
      'WARNING: JWT_SECRET not set. Using dev fallback. ' +
      'DO NOT use in production.'
    )
  }
  _jwtSecret = 'dev-secret-change-me-DO-NOT-USE-IN-PRODUCTION'
  return _jwtSecret
}

// Dummy hash for timing-safe login (prevents email enumeration). It must be a
// well-formed cost-12 bcrypt hash (60 chars) of a random, discarded secret:
// bcrypt rejects a malformed hash in ~1 ms instead of doing a full compare,
// which would make "no such account" measurably faster than "wrong password".
export const DUMMY_HASH = '$2b$12$wOZx1BTJJDONf/Kgbg472uG0LPK4fJ.a2aETijX6YRz2wpUAy0IAq'

export interface TokenPayload {
  userId: string
  email: string
  /** Family role. Optional for backward compat with tokens issued before 2026-06-06. */
  role?: string
  /** Family ID. Optional for the same reason. */
  family_id?: string | null
  /**
   * Session generation, mirrored from `User.token_version` at signing time.
   * A password reset/change increments the DB column, which makes every JWT
   * carrying an older `tv` fail authentication. Tokens issued before this claim
   * existed are treated as generation 0, which matches the column default — so
   * deploying this does not sign existing sessions out.
   */
  tv?: number
  /** Per-issuance continuity nonce. Never account authority or a client credential. */
  sid?: string
}

async function configuredPasswordCompute(): Promise<LocalPasswordComputeAdapter | null> {
  // The Cloudflare Worker must have the private compute service configured; it
  // never silently falls back to in-request bcrypt when that binding is absent.
  const { getCloudflareContext } = await import('@opennextjs/cloudflare')
  const { createPasswordComputeServiceAdapter } = await import('./cloudflare/local-password-compute')
  const { env } = getCloudflareContext()
  const binding = (env as typeof env & {
    PASSWORD_COMPUTE?: PasswordComputeServiceBinding
  }).PASSWORD_COMPUTE
  return createPasswordComputeServiceAdapter(binding)
}

export async function hashPassword(password: string, routingKey?: string): Promise<string> {
  const compute = await configuredPasswordCompute()
  return compute
    ? compute.hashPassword(password, routingKey)
    : bcrypt.hash(password, 12)
}

export async function verifyPassword(
  password: string,
  hash: string,
  routingKey?: string,
): Promise<boolean> {
  const compute = await configuredPasswordCompute()
  return compute
    ? compute.verifyPassword(password, hash, routingKey)
    : bcrypt.compare(password, hash)
}

/**
 * Always run a full bcrypt comparison (through the private compute service on
 * native D1) even for non-existent users to prevent timing attacks.
 */
export async function safeVerifyPassword(
  password: string,
  hash: string | null,
  routingKey?: string,
): Promise<boolean> {
  const compute = await configuredPasswordCompute()
  return compute
    ? compute.verifyPassword(password, hash || DUMMY_HASH, routingKey)
    : bcrypt.compare(password, hash || DUMMY_HASH)
}

/**
 * Session tokens are HMAC-signed with the shared secret. Pin the algorithm on
 * both sides so a token can never be accepted under another algorithm (for
 * example if the key type or library defaults change).
 */
const JWT_ALGORITHM = 'HS256' as const

export function signToken(payload: TokenPayload): string {
  return jwt.sign({ ...payload, sid: randomUUID() }, getJwtSecret(), { algorithm: JWT_ALGORITHM, expiresIn: '7d' })
}

/**
 * A session token that lives for `seconds` only. Used by the MCP server
 * (src/lib/mcp/dispatch.ts) to call an API route in-process as the connected
 * parent; it never leaves the worker. It carries the same `tv` claim, so the
 * usual session-generation check still applies.
 */
export function signShortLivedToken(payload: TokenPayload, seconds: number): string {
  return jwt.sign({ ...payload, sid: randomUUID() }, getJwtSecret(), { algorithm: JWT_ALGORITHM, expiresIn: seconds })
}

export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] }) as jwt.JwtPayload
    if (!decoded.userId || !decoded.email) {
      return null
    }
    // role + family_id are optional (older tokens don't have them) and are
    // NOT authoritative: `verifySessionToken` (src/lib/session.ts) replaces
    // both with the database values on every request (D6, #102). Only code
    // that calls verifyToken directly sees the claims, and it must not use
    // them for authorization.
    return {
      userId: decoded.userId as string,
      email: decoded.email as string,
      role: (decoded as any).role,
      family_id: (decoded as any).family_id ?? null,
      // Absent on tokens minted before the tv claim existed — generation 0.
      tv: typeof (decoded as any).tv === 'number' ? (decoded as any).tv : 0,
      sid: typeof decoded.sid === 'string' && /^[a-f0-9-]{36}$/.test(decoded.sid) ? decoded.sid : undefined,
    }
  } catch {
    return null
  }
}

export function checkRateLimit(
  _key: string,
  _maxAttempts = 10,
  _windowMs = 15 * 60 * 1000
): { allowed: boolean; retryAfterMs: number } {
  throw new Error(
    'checkRateLimit from @/lib/auth is removed. Import checkRateLimit from @/lib/rate-limit-db.'
  )
}
