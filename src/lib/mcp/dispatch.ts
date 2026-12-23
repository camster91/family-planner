/**
 * Runs an app API route in-process as the connected parent, so an AI app gets
 * exactly what that parent gets in the app: the same route code, household
 * scoping, feature gates, role rules, validation and idempotency. Nothing here
 * re-implements a feature.
 *
 * The call carries a session cookie that lives for 60 seconds and never leaves
 * the worker. CSRF does not apply: it protects cookie sessions from forged
 * browser requests, and this request is built server-side after a Bearer
 * token check.
 */
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { signShortLivedToken } from '@/lib/auth'
import { REQUEST_ID_HEADER } from '@/lib/request-id'
import type { McpActor } from './oauth-store'
import { API_ROUTES } from './api-routes.generated'
import type { ApiRouteEntry, HttpMethod, RouteHandler } from './api-route-types'

const MAX_RESPONSE_CHARS = 200_000
const MAX_BODY_CHARS = 500_000

/**
 * Routes an AI app may not call, with the reason it is told. Everything else
 * is open, subject to the route's own rules for a parent.
 */
const BLOCKED: Array<{ test: (pattern: string) => boolean; reason: string }> = [
  { test: (p) => p.startsWith('/api/auth/'), reason: 'Sign-in, password and email-verification actions are only available in the app.' },
  { test: (p) => p === '/api/users/deletion', reason: 'Deleting an account is only available in the app.' },
  { test: (p) => p === '/api/users/elevation-pin', reason: 'The tablet PIN can only be changed in the app.' },
  { test: (p) => p.startsWith('/api/device/'), reason: 'These routes are for the paired fridge tablet only.' },
  { test: (p) => p.startsWith('/api/cron/'), reason: 'Scheduled jobs are not callable.' },
  { test: (p) => p.startsWith('/api/platform/'), reason: 'Service keys and the sample household are only available in the app.' },
  { test: (p) => p.startsWith('/api/mcp'), reason: 'AI connection routes are not callable from an AI app.' },
  { test: (p) => p === '/api/family/feed-token', reason: 'Calendar feed secrets are only shown in the app.' },
  { test: (p) => p === '/api/handoff/share/[token]', reason: 'Public share links are not for signed-in use.' },
  {
    test: (p) => p.startsWith('/api/calendar/connections/[provider]/'),
    reason: 'Connecting a calendar account needs a browser sign-in; do it in the app (Settings → Calendar).',
  },
  {
    test: (p) => p === '/api/upload' || p.startsWith('/api/files/') || p.startsWith('/api/messages/attachments'),
    reason: 'File uploads and downloads are binary and are only available in the app.',
  },
  { test: (p) => p === '/api/analytics/event', reason: 'Internal analytics.' },
]

export function blockedReason(pattern: string): string | null {
  return BLOCKED.find((b) => b.test(pattern))?.reason ?? null
}

export function callableRoutes(): ApiRouteEntry[] {
  return API_ROUTES.filter((r) => blockedReason(r.path) === null)
}

function segmentsOf(path: string): string[] {
  return path.split('/').filter(Boolean)
}

/** Match a concrete path to a route pattern. Static segments win over `[param]`. */
export function matchRoute(path: string, routes: ApiRouteEntry[] = API_ROUTES): { entry: ApiRouteEntry; params: Record<string, string | string[]> } | null {
  const parts = segmentsOf(path)
  let best: { entry: ApiRouteEntry; params: Record<string, string | string[]>; score: number } | null = null
  for (const entry of routes) {
    const pattern = segmentsOf(entry.path)
    const params: Record<string, string | string[]> = {}
    let score = 0
    let ok = true
    let i = 0
    for (; i < pattern.length; i++) {
      const seg = pattern[i]
      const catchAll = /^\[\.\.\.(\w+)\]$/.exec(seg)
      if (catchAll) {
        if (i >= parts.length) ok = false
        else params[catchAll[1]] = parts.slice(i)
        i = parts.length
        break
      }
      if (i >= parts.length) {
        ok = false
        break
      }
      const dynamic = /^\[(\w+)\]$/.exec(seg)
      if (dynamic) params[dynamic[1]] = decodeURIComponent(parts[i])
      else if (seg === parts[i]) score += 1
      else {
        ok = false
        break
      }
    }
    if (!ok || i !== parts.length || pattern.length === 0) continue
    if (!best || score > best.score) best = { entry, params, score }
  }
  return best ? { entry: best.entry, params: best.params } : null
}

export interface ApiCall {
  method: string
  path: string
  query?: Record<string, unknown>
  body?: unknown
  headers?: Record<string, unknown>
}

export interface ApiResult {
  status: number
  ok: boolean
  body: unknown
  /** Response headers an AI may need (idempotency replay, versions). */
  headers?: Record<string, string>
  /** The Idempotency-Key a write used. Send it again to retry the same write safely. */
  idempotency_key?: string
  error?: string
}

/** Headers an AI may set; everything security-relevant is set here instead. */
function isAllowedExtraHeader(name: string): boolean {
  const n = name.toLowerCase()
  if (['cookie', 'authorization', 'host', 'content-length', 'content-type', 'origin', 'referer', 'x-pathname', REQUEST_ID_HEADER.toLowerCase()].includes(n)) return false
  if (n.startsWith('x-forwarded') || n.startsWith('cf-') || n.startsWith('sec-') || n.startsWith('x-middleware') || n.startsWith('next-')) return false
  return n === 'idempotency-key' || n === 'if-match' || n === 'if-none-match' || n.startsWith('x-')
}

const KEPT_RESPONSE_HEADERS = ['idempotency-replayed', 'etag', 'retry-after', 'location']

function errorResult(status: number, error: string): ApiResult {
  return { status, ok: false, body: null, error }
}

export async function callApi(actor: McpActor, call: ApiCall, origin: string): Promise<ApiResult> {
  const method = String(call.method || 'GET').toUpperCase() as HttpMethod
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return errorResult(400, 'method must be GET, POST, PUT, PATCH or DELETE.')
  if (typeof call.path !== 'string') return errorResult(400, 'path is required, e.g. /api/chores.')
  const [rawPath, inlineQuery = ''] = call.path.split('?', 2)
  const path = rawPath.replace(/\/+$/, '') || '/'
  if (!path.startsWith('/api/') || path.includes('..') || path.includes('//') || /[\u0000-\u001f\\]/.test(path)) {
    return errorResult(400, 'path must be an app API path such as /api/chores.')
  }
  const match = matchRoute(path)
  if (!match) return errorResult(404, `No API route matches ${path}. Use list_api_endpoints to see them.`)
  const blocked = blockedReason(match.entry.path)
  if (blocked) return errorResult(403, blocked)
  if (!match.entry.methods.includes(method)) {
    return errorResult(405, `${match.entry.path} supports ${match.entry.methods.join(', ')}, not ${method}.`)
  }

  const url = new URL(path, origin)
  const inline = new URLSearchParams(inlineQuery)
  inline.forEach((v, k) => url.searchParams.append(k, v))
  for (const [k, v] of Object.entries(call.query ?? {})) {
    if (v === undefined || v === null) continue
    if (Array.isArray(v)) v.forEach((item) => url.searchParams.append(k, String(item)))
    else url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
  }

  const headers = new Headers()
  for (const [k, v] of Object.entries(call.headers ?? {})) {
    if (typeof v === 'string' && isAllowedExtraHeader(k)) headers.set(k, v)
  }
  const session = signShortLivedToken({ userId: actor.userId, email: actor.email, tv: actor.tokenVersion }, 60)
  headers.set('cookie', `session_token=${session}`)
  headers.set(REQUEST_ID_HEADER, randomUUID())
  headers.set('user-agent', 'Herewoven-MCP')
  // Retried AI calls must not double-create: every write gets a key unless
  // the AI supplied its own (to retry the same write on purpose).
  if (method !== 'GET' && !headers.has('idempotency-key')) headers.set('idempotency-key', randomUUID())

  let body: string | undefined
  if (call.body !== undefined && call.body !== null && method !== 'GET') {
    body = typeof call.body === 'string' ? call.body : JSON.stringify(call.body)
    if (body.length > MAX_BODY_CHARS) return errorResult(413, 'The request body is too large.')
    headers.set('content-type', 'application/json')
  }

  const mod = (await match.entry.load()) as Partial<Record<HttpMethod, RouteHandler>>
  const handler = mod[method]
  if (typeof handler !== 'function') return errorResult(405, `${match.entry.path} has no ${method} handler.`)

  const request = new NextRequest(url, { method, headers, body })
  let response: Response
  try {
    response = await handler(request as never, { params: Promise.resolve(match.params) })
  } catch {
    return errorResult(500, 'The app could not complete that request.')
  }

  const kept: Record<string, string> = {}
  for (const h of KEPT_RESPONSE_HEADERS) {
    const v = response.headers.get(h)
    if (v) kept[h] = v
  }
  const type = response.headers.get('content-type') ?? ''
  let parsed: unknown = null
  if (type.includes('json')) {
    const text = await response.text()
    if (text.length > MAX_RESPONSE_CHARS) parsed = { truncated: true, preview: text.slice(0, MAX_RESPONSE_CHARS) }
    else {
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = text
      }
    }
  } else if (type.startsWith('text/') || type.includes('calendar') || type.includes('xml')) {
    const text = await response.text()
    parsed = text.length > MAX_RESPONSE_CHARS ? `${text.slice(0, MAX_RESPONSE_CHARS)}…` : text
  } else if (response.body) {
    parsed = { note: `Binary response (${type || 'unknown type'}) not shown.` }
  }
  const result: ApiResult = { status: response.status, ok: response.ok, body: parsed }
  if (Object.keys(kept).length) result.headers = kept
  if (method !== 'GET') result.idempotency_key = headers.get('idempotency-key') ?? undefined
  return result
}
