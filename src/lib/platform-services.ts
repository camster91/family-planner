/**
 * The outside services on the owner's page (Settings, Herewoven owner). The
 * owner pastes one key; this checks it with the service and finds or makes the
 * rest. Server-only.
 */
import { randomBytes } from 'node:crypto'
import { isValidTokenKey } from '@/lib/calendar-sync/token-crypto'
import type { PlatformSettingKey, PlatformSettings } from '@/lib/platform-settings'
import { maskSecret } from '@/lib/secret-box'
import { PRODUCT_BRAND } from '@/lib/brand'

export type PlatformServiceId = 'mailgun' | 'anthropic' | 'google' | 'microsoft' | 'support' | 'chatgpt'

interface ServiceSpec {
  /** What the owner types. All are needed. */
  typed: readonly PlatformSettingKey[]
  /** What Herewoven fills in. Removed together with the typed values. */
  found?: readonly PlatformSettingKey[]
  /** The value that is safe to show in full; otherwise the first typed value is masked. */
  show?: PlatformSettingKey
}

export const PLATFORM_SERVICES: Record<PlatformServiceId, ServiceSpec> = {
  mailgun: { typed: ['MAILGUN_API_KEY'], found: ['MAILGUN_DOMAIN', 'MAILGUN_FROM', 'MAILGUN_API_BASE'], show: 'MAILGUN_FROM' },
  anthropic: { typed: ['PLATFORM_ANTHROPIC_API_KEY'] },
  // CALENDAR_TOKEN_KEY is made here but never removed: it opens every saved calendar connection.
  google: { typed: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'], show: 'GOOGLE_CLIENT_ID' },
  microsoft: { typed: ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'], show: 'MICROSOFT_CLIENT_ID' },
  support: { typed: ['SUPPORT_EMAIL'], show: 'SUPPORT_EMAIL' },
  chatgpt: { typed: ['OPENAI_APPS_DOMAIN_CODE'], show: 'OPENAI_APPS_DOMAIN_CODE' },
}

export function isPlatformService(value: unknown): value is PlatformServiceId {
  return typeof value === 'string' && Object.hasOwn(PLATFORM_SERVICES, value)
}

const FORMATS: Partial<Record<PlatformSettingKey, RegExp>> = {
  MAILGUN_DOMAIN: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
  PLATFORM_ANTHROPIC_API_KEY: /^sk-ant-[\w-]{20,}$/,
  GOOGLE_CLIENT_ID: /^[\w-]+\.apps\.googleusercontent\.com$/,
  MICROSOFT_CLIENT_ID: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  SUPPORT_EMAIL: /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/,
  OPENAI_APPS_DOMAIN_CODE: /^[\w.~+/=-]{8,300}$/,
}

/** Codes the page turns into words (src/i18n/platform-admin.ts). */
export type ServiceErrorCode = 'BAD_VALUE' | 'KEY_REFUSED' | 'NO_DOMAIN' | 'CHOOSE_DOMAIN' | 'NO_ANSWER'
export class PlatformServiceError extends Error {
  constructor(readonly code: ServiceErrorCode, readonly options?: string[]) {
    super(code)
    this.name = 'PlatformServiceError'
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** GET with a short limit. Null means the service refused the key. */
async function ask<T>(url: string, headers: Record<string, string>, fetchImpl: FetchLike): Promise<T | null> {
  let response: Response
  try {
    response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new PlatformServiceError('NO_ANSWER')
  }
  if (response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new PlatformServiceError('NO_ANSWER')
  return (await response.json()) as T
}

const MAILGUN_BASES = ['https://api.mailgun.net', 'https://api.eu.mailgun.net'] as const

async function findMailgun(key: string, chosen: string | undefined, fetchImpl: FetchLike): Promise<PlatformSettings> {
  const headers = { Authorization: `Basic ${btoa(`api:${key}`)}` }
  const domains: Array<{ name: string; base: string }> = []
  let accepted = false
  for (const base of MAILGUN_BASES) {
    const found = await ask<{ items?: Array<{ name: string; state?: string }> }>(`${base}/v4/domains?limit=100`, headers, fetchImpl)
    if (!found) continue
    accepted = true
    for (const { name, state } of found.items ?? []) {
      if (state === 'active' && !/^sandbox.*\.mailgun\.org$/.test(name)) domains.push({ name, base })
    }
  }
  if (!accepted) throw new PlatformServiceError('KEY_REFUSED')
  if (domains.length === 0) throw new PlatformServiceError('NO_DOMAIN')
  const domain = chosen ? domains.find((d) => d.name === chosen) : domains.length === 1 ? domains[0] : undefined
  if (!domain) throw new PlatformServiceError('CHOOSE_DOMAIN', domains.map((d) => d.name))
  return { MAILGUN_DOMAIN: domain.name, MAILGUN_API_BASE: domain.base, MAILGUN_FROM: `${PRODUCT_BRAND.wordmark} <noreply@${domain.name}>` }
}

/** Checks what the owner typed and returns everything to save. */
export async function setUpService(
  service: PlatformServiceId,
  input: Record<string, unknown>,
  saved: PlatformSettings,
  fetchImpl: FetchLike = fetch,
): Promise<PlatformSettings> {
  const values: PlatformSettings = {}
  for (const key of PLATFORM_SERVICES[service].typed) {
    const value = typeof input[key] === 'string' ? (input[key] as string).trim() : ''
    if (!value || value.length > 500 || /[\s\u0000-\u001f]/.test(value) || (FORMATS[key] && !FORMATS[key]!.test(value))) {
      throw new PlatformServiceError('BAD_VALUE')
    }
    values[key] = value
  }
  if (service === 'mailgun') {
    const chosen = typeof input.MAILGUN_DOMAIN === 'string' ? input.MAILGUN_DOMAIN : undefined
    return { ...values, ...(await findMailgun(values.MAILGUN_API_KEY!, chosen, fetchImpl)) }
  }
  if (service === 'anthropic') {
    const models = await ask('https://api.anthropic.com/v1/models?limit=1', { 'x-api-key': values.PLATFORM_ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' }, fetchImpl)
    if (!models) throw new PlatformServiceError('KEY_REFUSED')
  }
  if ((service === 'google' || service === 'microsoft') && !saved.CALENDAR_TOKEN_KEY && !isValidTokenKey(process.env.CALENDAR_TOKEN_KEY)) {
    values.CALENDAR_TOKEN_KEY = randomBytes(32).toString('base64')
  }
  return values
}

export interface ServiceView {
  /** 'saved' on this page, 'worker' when a Cloudflare setting provides it, or 'off'. */
  state: 'saved' | 'worker' | 'off'
  /** Which key or address is in use. A secret is always masked. */
  hint: string | null
}

const WORKER_NAMES: Partial<Record<PlatformSettingKey, string>> = { PLATFORM_ANTHROPIC_API_KEY: 'FAMILY_AI_ANTHROPIC_API_KEY' }

export function describeServices(saved: PlatformSettings, env: Record<string, string | undefined> = process.env): Record<PlatformServiceId, ServiceView> {
  const view = (spec: ServiceSpec): ServiceView => {
    const main = spec.typed[0]
    if (saved[main]) return { state: 'saved', hint: spec.show ? (saved[spec.show] ?? null) : maskSecret(saved[main]!) }
    return { state: spec.typed.every((key) => env[WORKER_NAMES[key] ?? key]) ? 'worker' : 'off', hint: null }
  }
  return Object.fromEntries(Object.entries(PLATFORM_SERVICES).map(([id, spec]) => [id, view(spec)])) as Record<PlatformServiceId, ServiceView>
}
