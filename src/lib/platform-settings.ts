/**
 * Settings the app owner saves in Herewoven instead of in Cloudflare: one key
 * per outside service. Server-only.
 *
 * Values are stored in D1 as AES-256-GCM ciphertext bound to their name
 * (secret-box.ts) and are never sent back to a browser. The rest of the app
 * keeps reading `process.env`: `ensurePlatformSettings()` (called by the
 * middleware on every request) lays the saved values over it, so a saved value
 * wins over a Worker secret of the same name, and removing it brings the
 * secret back.
 */
import type { D1Store } from '@/lib/cloudflare/database'
import { SAMPLE_USER_ID } from '@/lib/sample-account'
import { decryptSecret, encryptSecret } from '@/lib/secret-box'

/** Names the owner's page may set. Anything else in the table is ignored. */
export const PLATFORM_SETTING_KEYS = [
  'MAILGUN_API_KEY',
  'MAILGUN_DOMAIN',
  'MAILGUN_FROM',
  'MAILGUN_API_BASE',
  'PLATFORM_ANTHROPIC_API_KEY',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'MICROSOFT_CLIENT_ID',
  'MICROSOFT_CLIENT_SECRET',
  'CALENDAR_TOKEN_KEY',
  'SUPPORT_EMAIL',
  'OPENAI_APPS_DOMAIN_CODE',
  'SAMPLE_HOUSEHOLD_EXPIRES_AT',
] as const
export type PlatformSettingKey = (typeof PLATFORM_SETTING_KEYS)[number]
export type PlatformSettings = Partial<Record<PlatformSettingKey, string>>

const isKey = (key: string): key is PlatformSettingKey => (PLATFORM_SETTING_KEYS as readonly string[]).includes(key)
const aad = (key: PlatformSettingKey) => `platform:${key}`

/** What each saved value is called in `process.env`. */
function toEnv(settings: PlatformSettings): Record<string, string> {
  const { PLATFORM_ANTHROPIC_API_KEY: claude, SAMPLE_HOUSEHOLD_EXPIRES_AT: _expires, ...rest } = settings
  return {
    ...(rest as Record<string, string>),
    // One Claude key runs every AI feature the app pays for. Pasting it is the
    // owner turning them on (src/lib/ai/flags.ts).
    ...(claude
      ? {
          FAMILY_AI_ANTHROPIC_API_KEY: claude,
          EVENT_IMPORT_ANTHROPIC_API_KEY: claude,
          INVENTORY_SCAN_ANTHROPIC_API_KEY: claude,
          FAMILY_CLAUDE_AI_KEY_SAVED: '1',
        }
      : {}),
  }
}

export async function readPlatformSettings(db: D1Store): Promise<PlatformSettings> {
  const { results } = await db
    .withSession('first-primary')
    .prepare('SELECT key, value_enc FROM "PlatformSetting"')
    .bind()
    .all<{ key: string; value_enc: string }>()
  const settings: PlatformSettings = {}
  for (const row of results) {
    if (!isKey(row.key)) continue
    const value = decryptSecret(row.value_enc, aad(row.key))
    if (value) settings[row.key] = value
  }
  return settings
}

/** Saves some settings and removes others in one step, then applies them here. */
export async function writePlatformSettings(db: D1Store, save: PlatformSettings, remove: readonly PlatformSettingKey[] = []): Promise<void> {
  const session = db.withSession('first-primary')
  const now = Date.now()
  await session.batch([
    ...remove.map((key) => session.prepare('DELETE FROM "PlatformSetting" WHERE key = ?1').bind(key)),
    ...(Object.entries(save) as Array<[PlatformSettingKey, string]>).map(([key, value]) =>
      session
        .prepare(
          `INSERT INTO "PlatformSetting" (key, value_enc, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT (key) DO UPDATE SET value_enc = excluded.value_enc, updated_at = excluded.updated_at`,
        )
        .bind(key, encryptSecret(value, aad(key)), now),
    ),
  ])
  await loadPlatformSettings(db)
}

// ---------------------------------------------------------------------------
// Laying the saved values over process.env. The state is on globalThis because
// the middleware and the route handlers are separate bundles in one isolate.

const FRESH_MS = 60_000
const RETRY_MS = 5_000
interface OverlayState {
  nextLoadAt: number
  /** The Worker's own value of every name laid over so far. */
  original: Map<string, string | undefined>
  loading: Promise<void> | null
}
const STATE_KEY = Symbol.for('herewoven.platformSettings')
function overlayState(): OverlayState {
  const holder = globalThis as unknown as Record<symbol, OverlayState | undefined>
  return (holder[STATE_KEY] ??= { nextLoadAt: 0, original: new Map(), loading: null })
}

export function applyPlatformSettings(settings: PlatformSettings): void {
  const { original } = overlayState()
  const next = toEnv(settings)
  for (const [name, value] of original) {
    if (name in next) continue
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
    original.delete(name)
  }
  for (const [name, value] of Object.entries(next)) {
    if (!original.has(name)) original.set(name, process.env[name])
    process.env[name] = value
  }
}

async function loadPlatformSettings(db: D1Store): Promise<void> {
  const settings = await readPlatformSettings(db)
  applyPlatformSettings(settings)
  overlayState().nextLoadAt = Date.now() + FRESH_MS
  // The sample household ends by itself, without a scheduled job: no password,
  // and a new session generation ends its sessions and AI connections. Its
  // made-up data goes the next time the owner opens their page. Deleting it
  // here would pull most of the app into the middleware bundle.
  if (Date.parse(settings.SAMPLE_HOUSEHOLD_EXPIRES_AT ?? '') <= Date.now()) {
    await db
      .prepare('UPDATE "User" SET password = NULL, token_version = token_version + 1 WHERE id = ?1 AND password IS NOT NULL')
      .bind(SAMPLE_USER_ID)
      .run()
  }
}

/** Loads the saved settings at most once a minute per isolate. Never throws: a database problem keeps the values already in use. */
export async function ensurePlatformSettings(): Promise<void> {
  const state = overlayState()
  if (Date.now() < state.nextLoadAt) return
  state.loading ??= (async () => {
    try {
      const { getD1Database } = await import('@/lib/cloudflare/database')
      await loadPlatformSettings(await getD1Database())
    } catch (error) {
      state.nextLoadAt = Date.now() + RETRY_MS
      console.warn('[platform-settings] could not load saved settings', error instanceof Error ? error.name : 'unknown')
    } finally {
      state.loading = null
    }
  })()
  await state.loading
}
