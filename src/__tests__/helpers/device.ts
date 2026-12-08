// Shared-device test helpers (#240) on the D1 harness (`useD1()` in the test
// file): family-A is household H1 (parent P1 = parent-a, teen T1, child C1,
// tablets D1 and D1b), family-B is H2 (parent P2 = parent-b, tablet D2). Every
// family-B text carries FOREIGN, so a body that contains it leaked the other
// household. The seeders write to the open harness database (`activeD1()`).
//
// Not a test file (jest only collects `*.test.ts`).
import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'
import { FAMILY_A, FAMILY_B, FOREIGN, USER_IDS, actAs, type UserKey } from './two-household'
import { activeD1, sessionToken } from './d1-harness'
import { hashToken } from '@/lib/tokens'
import { deviceClock } from '@/lib/device-http'
import { ACCESS_TTL_MS, REFRESH_TTL_MS } from '@/lib/device-session'

export const D1 = 'device-d1'
export const D1B = 'device-d1b'
export const D2 = 'device-d2'

/** H1 strings a device of another household must never see (and prohibited-domain canaries). */
export const H1_CANARIES = [
  'Household A',
  'Parent A',
  'Home dentist',
  'Home dishes',
  'Home milk',
  'Home pasta',
  'parent-a@example.test',
  'Home clinic',
  'Home password',
  'Home wifi',
  'Home school',
  'Home cough',
  'Home syrup',
  'Home peanuts',
  'Home pineapple',
  'Home Tomato',
  'Home shop',
  'Home hello',
  'Home bike',
  'Home birthday',
  'Home ice cream',
  'Home garage',
  'Home weekly',
  '1 Home Street',
  'invitea1',
  'feed-token-a',
  'share-token-a',
]

export function enableSharedDevice() {
  process.env.SHARED_DEVICE_ENABLED = 'true'
}

export function disableSharedDevice() {
  delete process.env.SHARED_DEVICE_ENABLED
}

let frozen: Date | null = null

/** Fix the device clock (used by every device route and helper). */
export function setNow(date: Date) {
  frozen = new Date(date)
  deviceClock.now = () => new Date(frozen!.getTime())
}

export function advance(ms: number) {
  setNow(new Date((frozen ?? new Date()).getTime() + ms))
}

export function resetClock() {
  frozen = null
  deviceClock.now = () => new Date()
}

export function now(): Date {
  return deviceClock.now()
}

export interface SeededDevice {
  deviceId: string
  sessionId: string
  access: string
  refresh: string
  cookies: Record<string, string>
}

let tokenSeq = 0

/**
 * The two households every device fixture sits in, on the open D1 harness
 * database (`useD1()`): the two-household names and ids, with every family-B
 * text carrying FOREIGN. Members are verified and use the schema defaults.
 */
export function seedDeviceHouseholds() {
  const d1 = activeD1()
  const T0 = new Date('2026-09-01T00:00:00Z')
  d1.insert('Family', [
    { id: FAMILY_A, name: 'Household A', invite_code: 'invitea1', feed_token: 'feed-token-a', created_at: T0 },
    { id: FAMILY_B, name: `Household ${FOREIGN}`, invite_code: 'inviteb1', feed_token: 'feed-token-b', created_at: T0 },
  ])
  const members: Array<[UserKey, string, 'parent' | 'teen' | 'child', string | null]> = [
    ['parentA', 'Parent A', 'parent', FAMILY_A],
    ['teenA', 'Teen A', 'teen', FAMILY_A],
    ['childA', 'Child A', 'child', FAMILY_A],
    ['parentB', `Parent ${FOREIGN}`, 'parent', FAMILY_B],
    ['childB', `Child ${FOREIGN}`, 'child', FAMILY_B],
    ['loner', 'Loner', 'parent', null],
  ]
  for (const [key, name, role, familyId] of members) {
    d1.seed.user({ id: USER_IDS[key], name, role, family_id: familyId, email_verified: true, created_at: T0 })
  }
}

/**
 * Insert a paired, active device with one live session generation into the
 * open D1 harness database. The household must already exist
 * (seedDeviceHouseholds() or d1.seed.household); the pairing parent is
 * recorded only when that user row exists.
 */
export function seedDevice(deviceId: string, familyId: string, label = 'Kitchen tablet'): SeededDevice {
  const d1 = activeD1()
  if (!d1.get('SELECT id FROM "Family" WHERE id = ?', familyId)) {
    throw new Error(`seedDevice: household ${familyId} is not seeded (call seedDeviceHouseholds() or d1.seed.household first)`)
  }
  const t = now()
  tokenSeq += 1
  const access = `fpd1_a_test-${deviceId}-${tokenSeq}`
  const refresh = `fpd1_r_test-${deviceId}-${tokenSeq}`
  const parentId = familyId === FAMILY_A ? USER_IDS.parentA : USER_IDS.parentB
  const parent = d1.get('SELECT id FROM "User" WHERE id = ? AND family_id = ?', parentId, familyId) ? parentId : null
  d1.insert('HouseholdDevice', {
    id: deviceId,
    family_id: familyId,
    label,
    platform: 'android',
    created_by: parent,
    confirmed_by: parent,
    paired_at: t,
    last_seen_app_version: '1.0',
    created_at: t,
    updated_at: t,
  })
  const sessionId = `session-${deviceId}-${tokenSeq}`
  d1.insert('DeviceSession', {
    id: sessionId,
    device_id: deviceId,
    family_id: familyId,
    access_token_hash: hashToken(access),
    access_expires_at: new Date(t.getTime() + ACCESS_TTL_MS),
    refresh_token_hash: hashToken(refresh),
    refresh_expires_at: new Date(t.getTime() + REFRESH_TTL_MS),
    created_at: t,
  })
  return { deviceId, sessionId, access, refresh, cookies: { fp_device: access, fp_device_refresh: refresh } }
}

/**
 * Standard fixture: D1 and D1b in H1, D2 in H2. Seeds the two households
 * first when the database does not have them yet.
 */
export function seedDevices() {
  if (!activeD1().get('SELECT id FROM "Family" WHERE id = ?', FAMILY_A)) seedDeviceHouseholds()
  return {
    d1: seedDevice(D1, FAMILY_A, 'Kitchen tablet'),
    d1b: seedDevice(D1B, FAMILY_A, 'Hall tablet'),
    d2: seedDevice(D2, FAMILY_B, `${FOREIGN} tablet`),
  }
}

// Low bcrypt cost keeps the suite fast; production uses cost 12.
export function setPassword(who: UserKey, password: string) {
  const changed = activeD1().run('UPDATE "User" SET password = ? WHERE id = ?', bcrypt.hashSync(password, 4), USER_IDS[who])
  if (changed !== 1) throw new Error(`setPassword: user ${USER_IDS[who]} is not seeded`)
}

export function setPin(who: UserKey, pin: string, familyId?: string) {
  const d1 = activeD1()
  const user = d1.get<{ id: string; family_id: string | null }>('SELECT id, family_id FROM "User" WHERE id = ?', USER_IDS[who])
  if (!user) throw new Error(`setPin: user ${USER_IDS[who]} is not seeded`)
  d1.insert('ParentElevationPin', {
    user_id: user.id,
    family_id: familyId ?? user.family_id,
    pin_hash: bcrypt.hashSync(pin, 4),
    locked_until: null,
    created_at: now(),
    updated_at: now(),
  })
}

export type DeviceRequestOptions = {
  method?: string
  path?: string
  query?: Record<string, string>
  body?: unknown
  cookies?: Record<string, string | undefined>
  headers?: Record<string, string>
  /** Person session (session_token), optional. */
  as?: UserKey | null
  ip?: string
}

/** A request with arbitrary cookies/headers, e.g. only a device cookie. */
export function deviceReq(opts: DeviceRequestOptions = {}): any {
  const token = actAs(opts.as ?? null)
  const cookies: Record<string, string | undefined> = { ...(opts.cookies ?? {}) }
  if (token) cookies.session_token = token
  const url = new URL(`http://localhost${opts.path ?? '/api/device/test'}`)
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v)
  return {
    method: opts.method ?? 'GET',
    url: url.toString(),
    nextUrl: url,
    headers: new Headers({ 'x-forwarded-for': opts.ip ?? '198.51.100.7', ...(opts.headers ?? {}) }),
    cookies: { get: (name: string) => (cookies[name] ? { value: cookies[name] as string } : undefined) },
    json: async () => {
      if (opts.body === undefined) throw new SyntaxError('Unexpected end of JSON input')
      return opts.body
    },
    text: async () => JSON.stringify(opts.body ?? null),
  }
}

/**
 * A real NextRequest for routes on the D1 harness: device cookies as given,
 * and for `as` a real signed person session (token_version read from D1).
 */
export function deviceRequest(opts: DeviceRequestOptions = {}): NextRequest {
  const cookies: Record<string, string | undefined> = { ...(opts.cookies ?? {}) }
  if (opts.as) {
    const userId = USER_IDS[opts.as]
    const row = activeD1().get<{ token_version: number }>('SELECT token_version FROM "User" WHERE id = ?', userId)
    cookies.session_token = sessionToken(userId, row?.token_version ?? 0)
  }
  const url = new URL(`http://localhost${opts.path ?? '/api/device/test'}`)
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v)
  const headers = new Headers({ 'x-forwarded-for': opts.ip ?? '198.51.100.7', ...(opts.headers ?? {}) })
  const cookie = Object.entries(cookies)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
  if (cookie) headers.set('cookie', cookie)
  let body: string | undefined
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  }
  return new NextRequest(url, { method: opts.method ?? 'GET', headers, body })
}

type CookieWrite = { name: string; value: string; options: Record<string, unknown> }

/** Every cookie a response set: the two-household mock's log, or a real NextResponse's jar. */
function cookieWrites(res: any): CookieWrite[] {
  if (Array.isArray(res?.setCookies)) return res.setCookies
  const all = typeof res?.cookies?.getAll === 'function' ? res.cookies.getAll() : []
  return all.map(({ name, value, ...options }: { name: string; value: string }) => ({ name, value, options }))
}

/** The value a response set for a cookie, or undefined if it was not set. */
export function setCookie(res: any, name: string): { value: string; options: Record<string, unknown> } | undefined {
  const all = cookieWrites(res).filter((c) => c.name === name)
  return all[all.length - 1]
}

export function clearsDeviceCookies(res: any): boolean {
  return ['fp_device', 'fp_device_refresh'].every((n) => {
    const c = setCookie(res, n)
    return c !== undefined && c.value === '' && c.options.maxAge === 0
  })
}

/** New cookies from a response, for the next request. */
export function nextCookies(res: any, prev: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const out = { ...prev }
  for (const c of cookieWrites(res)) out[c.name] = c.value || undefined
  return out
}

export async function errorCode(res: any): Promise<string | undefined> {
  const body = await res.json()
  return body?.error?.code
}

export { FAMILY_A, FAMILY_B, USER_IDS }

// Transitional: files still on the fake Prisma import `db` through this
// helper (device-route-allowlist, audit-writes, verify-email). The device
// seeders above no longer write to it; remove with the fake database.
export { db } from './two-household'
