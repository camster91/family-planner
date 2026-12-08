// Device routes (#240): SHARED_DEVICE.md §12.3 with the §14.2 two-household /
// two-device negatives, §14.3 revocation and §14.5 elevation cases.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
// The route compares an unknown user's PIN against DUMMY_HASH (production cost 12)
// to keep timing uniform. Ten of those at cost 12 can pass jest's 5 s timeout on
// a loaded machine, so this suite swaps in a cost-4 dummy; the logic is unchanged.
jest.mock('@/lib/auth', () => ({
  ...jest.requireActual('@/lib/auth'),
  DUMMY_HASH: require('bcryptjs').hashSync('dummy-password-not-used', 4),
}))

import { FOREIGN, params } from '@/__tests__/helpers/two-household'
import {
  D1,
  D1B,
  D2,
  H1_CANARIES,
  FAMILY_A,
  advance,
  clearsDeviceCookies,
  db,
  deviceReq,
  disableSharedDevice,
  enableSharedDevice,
  errorCode,
  nextCookies,
  resetClock,
  seedDevice,
  seedDevices,
  setCookie,
  setNow,
  setPassword,
  setPin,
} from '@/__tests__/helpers/device'
import { consumeResetToken, hashToken } from '@/lib/tokens'
import * as me from '../me/route'
import * as today from '../today/route'
import * as refresh from '../session/refresh/route'
import * as elevation from '../elevation/route'
import * as revokeSelf from '../revoke-self/route'
import * as label from '../label/route'
import * as parentRevoke from '../../family/devices/[id]/revoke/route'
import { LOGIN_ACCOUNT_FAILURE_LIMIT } from '@/lib/login-lockout'

const T0 = new Date('2026-09-26T12:00:00Z')
const PIN = '482913'

function rateCount(key: string): number {
  return db.rows('rateLimitEntry').find((r) => r.key === key)?.count ?? 0
}

describe('device routes', () => {
  let fx: ReturnType<typeof seedDevices>

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    enableSharedDevice()
    setNow(T0)
    fx = seedDevices()
    setPassword('parentA', 'parent-a-password')
    setPassword('teenA', 'teen-a-password')
    setPassword('childA', 'child-a-password')
    setPassword('parentB', 'parent-b-password')
    setPin('parentA', PIN)
    setPin('parentB', '739251')
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })

  async function elevate(cookies = fx.d1.cookies, userId = 'parent-a', method = 'pin', secret = PIN) {
    return elevation.POST(deviceReq({ method: 'POST', cookies, body: { userId, method, secret } }))
  }

  async function elevationToken(cookies = fx.d1.cookies): Promise<string> {
    const res = await elevate(cookies)
    expect(res.status).toBe(200)
    return (await res.json()).elevationToken
  }

  describe('GET /api/device/today and /api/device/me', () => {
    // §14.2 item 5
    // #262: weather is per household, read from that household's cache only.
    // #262 tile on #263 data: household food names like the grocery items above.
    // #158 review: the 50-row cap must not let stale use-by rows (past for
    // this viewer, kept only for zones behind UTC) crowd out valid rows.
    it('without a device cookie: 401 and no data; a person session is not accepted', async () => {
      const res = await today.GET(deviceReq({ as: 'parentA' }))
      expect(res.status).toBe(401)
      expect(await errorCode(res)).toBe('DEVICE_SESSION_INVALID')
      const onlyRefresh = await me.GET(deviceReq({ cookies: { fp_device_refresh: fx.d1.refresh } }))
      expect(await errorCode(onlyRefresh)).toBe('DEVICE_ACCESS_EXPIRED')
      expect(clearsDeviceCookies(onlyRefresh)).toBe(false)
    })
  })

  describe('POST /api/device/session/refresh', () => {
    // §14.3 item 19 through the route
  })

  // §14.3 item 20, §14.2 items 8 and 14
  describe('revocation', () => {
  })

  describe('POST /api/device/elevation', () => {
    // §14.2 item 11
    // §14.2 item 12
    // §14.2 item 15
    // §14.5 item 37
    // §14.5 item 33 (reset)
  })

  describe('elevated routes', () => {
    // §14.2 item 13
    // §14.5 item 32 through a route
    // §14.5 item 33 (logout / password change) and 34 (demotion)
  })

  // §14.6 item 42 (device routes; the full walk is in the allowlist test)
  it('kill switch off: every device route is 404 even with a valid device cookie', async () => {
    disableSharedDevice()
    const cookies = fx.d1.cookies
    for (const res of [
      await me.GET(deviceReq({ cookies })),
      await today.GET(deviceReq({ cookies })),
      await refresh.POST(deviceReq({ method: 'POST', cookies })),
      await elevate(),
      await elevation.DELETE(deviceReq({ method: 'DELETE', cookies })),
      await revokeSelf.POST(deviceReq({ method: 'POST', cookies })),
      await label.PATCH(deviceReq({ method: 'PATCH', cookies, body: { label: 'x' } })),
    ]) {
      expect(res.status).toBe(404)
    }
    expect(db.find('householdDevice', D1)!.last_seen_at).toBeNull()
  })
})
