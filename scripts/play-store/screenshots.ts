/**
 * Google Play and App Store screenshots from the fixture households (#138).
 *
 * Signs in with the synthetic #154 fixture accounts (src/lib/fixtures/dataset.ts,
 * no real people) against a LOCAL server and saves PNGs of the key screens at
 * Play's phone, 7-inch tablet and 10-inch tablet sizes. Every Play image is exactly
 * 16:9 or 9:16 with each side at least 1080 px, which meets Play's screenshot
 * rules (PNG/JPEG, sides 320-3840 px for phones and 1080-7680 px for tablets,
 * long side at most twice the short side). The iphone and ipad sets use Apple's
 * own sizes instead (see docs/product/APP_STORE_LISTING.md).
 *
 * Usage (start the app first, in another terminal):
 *   npm run dev:d1                      # local D1 + fixtures, http://localhost:3000
 *   npm run play:screenshots            # English
 *   npm run play:screenshots -- --locale es
 *   npm run play:screenshots -- --base-url http://localhost:3001 --only phone
 *
 * Options:
 *   --base-url <url>   default http://localhost:3000 (PLAY_SCREENSHOTS_BASE_URL).
 *                      Only localhost / 127.0.0.1 / [::1] / *.localhost / *.test
 *                      are accepted: the fixture password must never be sent to
 *                      a real deployment.
 *   --locale <en|es>   app language (sets the same browser storage key as
 *                      Settings > Language). Default en.
 *   --only <device>    phone | tablet7 | tablet10 | iphone | ipad (repeatable). Default all.
 *   --out <dir>        default play-store-screenshots (gitignored).
 *   --channel <name>   browser channel, e.g. chrome, when Playwright's own
 *                      Chromium is not installed (PLAY_SCREENSHOTS_CHANNEL).
 *
 * Output: <out>/<locale>/<device>/<nn>-<screen>.png. Review every image before
 * uploading: the fixture names say "Fixture" on purpose, and nothing here is
 * uploaded anywhere.
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { FIXTURE_EMAILS, FIXTURE_PASSWORD } from '../../src/lib/fixtures/dataset'

type DeviceName = 'phone' | 'tablet7' | 'tablet10' | 'iphone' | 'ipad'
type Who = 'parent' | 'child'

interface Device {
  name: DeviceName
  /** CSS viewport; width x height x scale gives the PNG size. */
  portrait: { width: number; height: number }
  landscape: { width: number; height: number }
  scale: number
  mobile: boolean
  /** Orientation for ordinary screens; the fridge board is always landscape. */
  screens: 'portrait' | 'landscape'
}

interface Shot {
  id: string
  who: Who
  path: string
  /** Fridge board: tablets only, landscape. */
  fridge?: boolean
}

// 1080x1920, 1080x1920 / 1920x1080, 2560x1440 / 1440x2560.
const DEVICES: Device[] = [
  { name: 'phone', portrait: { width: 432, height: 768 }, landscape: { width: 768, height: 432 }, scale: 2.5, mobile: true, screens: 'portrait' },
  { name: 'tablet7', portrait: { width: 540, height: 960 }, landscape: { width: 960, height: 540 }, scale: 2, mobile: false, screens: 'portrait' },
  { name: 'tablet10', portrait: { width: 720, height: 1280 }, landscape: { width: 1280, height: 720 }, scale: 2, mobile: false, screens: 'landscape' },
  // App Store: 1206x2622 (6.3-inch iPhone) and 2064x2752 (13-inch iPad).
  { name: 'iphone', portrait: { width: 402, height: 874 }, landscape: { width: 874, height: 402 }, scale: 3, mobile: true, screens: 'portrait' },
  { name: 'ipad', portrait: { width: 1032, height: 1376 }, landscape: { width: 1376, height: 1032 }, scale: 2, mobile: false, screens: 'portrait' },
]

const SHOTS: Shot[] = [
  { id: 'today', who: 'parent', path: '/dashboard/today' },
  { id: 'calendar', who: 'parent', path: '/dashboard/calendar' },
  { id: 'chores-parent', who: 'parent', path: '/dashboard/chores' },
  { id: 'chores-kid', who: 'child', path: '/dashboard/chores' },
  { id: 'lists', who: 'parent', path: '/dashboard/lists' },
  { id: 'meals', who: 'parent', path: '/dashboard/meals' },
  { id: 'fridge', who: 'parent', path: '/dashboard/today?mode=fridge', fridge: true },
]

const ACCOUNTS: Record<Who, string> = {
  parent: FIXTURE_EMAILS.familyA.parent,
  child: FIXTURE_EMAILS.familyA.child,
}

// Same key as LOCALE_STORAGE_KEY in src/i18n/core.tsx (Settings > Language).
const LOCALE_STORAGE_KEY = 'familyPlanner_language'

// Hides development-only overlays (the Next.js dev indicator and error toasts)
// so they never end up in a store image.
const HIDE_DEV_UI = 'nextjs-portal, [data-nextjs-toast], [data-next-badge-root] { display: none !important; }'

function args(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${key} needs a value`)
    out.set(key.slice(2), [...(out.get(key.slice(2)) ?? []), value])
    i++
  }
  return out
}

export function assertLocalBaseUrl(value: string): URL {
  const url = new URL(value)
  const host = url.hostname.toLowerCase()
  const local =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.test')
  if (!local || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`Refusing ${url.origin}: screenshots sign in with the fixture password, so only a local server is allowed.`)
  }
  return url
}

async function launch(channel: string | undefined): Promise<Browser> {
  if (channel) return chromium.launch({ channel })
  try {
    return await chromium.launch()
  } catch (error) {
    // No `npx playwright install chromium` on this machine: use installed Chrome.
    if (error instanceof Error && /Executable doesn't exist/i.test(error.message)) {
      console.log('Playwright Chromium is not installed; using the installed Chrome channel.')
      return chromium.launch({ channel: 'chrome' })
    }
    throw error
  }
}

async function signIn(context: BrowserContext, base: URL, who: Who): Promise<void> {
  const res = await context.request.post(new URL('/api/auth/login', base).href, {
    data: { email: ACCOUNTS[who], password: FIXTURE_PASSWORD },
    headers: { origin: base.origin },
  })
  if (res.status() !== 200) {
    throw new Error(`Sign-in as the fixture ${who} failed (${res.status()}). Is \`npm run dev:d1\` running and seeded?`)
  }
}

async function settle(page: Page): Promise<void> {
  // The board polls for updates, so "network idle" may never come; cap it.
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
  await page.addStyleTag({ content: HIDE_DEV_UI })
  await page.evaluate(() => document.fonts?.ready).catch(() => {})
  await page.waitForTimeout(800)
}

async function capture(
  browser: Browser,
  base: URL,
  locale: string,
  device: Device,
  shots: Shot[],
  who: Who,
  outDir: string,
): Promise<string[]> {
  const written: string[] = []
  const context = await browser.newContext({
    viewport: device[device.screens],
    deviceScaleFactor: device.scale,
    isMobile: device.mobile,
    hasTouch: true,
    locale: locale === 'es' ? 'es-MX' : 'en-US',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  try {
    await context.addInitScript(
      ([key, value]) => {
        try {
          window.localStorage.setItem(key, value)
        } catch {
          // Storage blocked: the app stays in English.
        }
      },
      [LOCALE_STORAGE_KEY, locale] as const,
    )
    await signIn(context, base, who)
    const page = await context.newPage()
    for (const shot of shots) {
      await page.setViewportSize(shot.fridge ? device.landscape : device[device.screens])
      const response = await page.goto(new URL(shot.path, base).href, { waitUntil: 'load', timeout: 300_000 })
      if (!response || response.status() >= 400) {
        throw new Error(`${shot.path} answered ${response?.status() ?? 'nothing'} for the fixture ${who}`)
      }
      if (new URL(page.url()).pathname.startsWith('/login')) {
        throw new Error(`${shot.path} redirected to sign-in for the fixture ${who}`)
      }
      await settle(page)
      const index = SHOTS.indexOf(shot) + 1
      const file = path.join(outDir, `${String(index).padStart(2, '0')}-${shot.id}.png`)
      await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' })
      written.push(file)
      console.log(`  ${path.relative(process.cwd(), file)}`)
    }
  } finally {
    await context.close()
  }
  return written
}

async function main(): Promise<void> {
  const opts = args()
  const base = assertLocalBaseUrl(opts.get('base-url')?.[0] ?? process.env.PLAY_SCREENSHOTS_BASE_URL ?? 'http://localhost:3000')
  const locale = opts.get('locale')?.[0] ?? 'en'
  if (!['en', 'es'].includes(locale)) throw new Error('--locale must be en or es')
  const only = opts.get('only') ?? []
  for (const name of only) {
    if (!DEVICES.some((d) => d.name === name)) throw new Error(`--only must be one of ${DEVICES.map((d) => d.name).join(', ')}`)
  }
  const devices = only.length ? DEVICES.filter((d) => only.includes(d.name)) : DEVICES
  const outRoot = path.resolve(opts.get('out')?.[0] ?? 'play-store-screenshots')
  const channel = opts.get('channel')?.[0] ?? process.env.PLAY_SCREENSHOTS_CHANNEL

  const health = await fetch(new URL('/api/health', base)).catch(() => null)
  if (!health) throw new Error(`Nothing answers at ${base.origin}. Start \`npm run dev:d1\` first.`)

  const browser = await launch(channel)
  let count = 0
  try {
    for (const device of devices) {
      const outDir = path.join(outRoot, locale, device.name)
      mkdirSync(outDir, { recursive: true })
      console.log(`${device.name} (${locale})`)
      const eligible = SHOTS.filter((s) => !s.fridge || !device.mobile)
      for (const who of ['parent', 'child'] as const) {
        const mine = eligible.filter((s) => s.who === who)
        if (mine.length) count += (await capture(browser, base, locale, device, mine, who, outDir)).length
      }
    }
  } finally {
    await browser.close()
  }
  console.log(`Saved ${count} screenshots under ${path.relative(process.cwd(), outRoot) || outRoot}. Review each one before any upload.`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
