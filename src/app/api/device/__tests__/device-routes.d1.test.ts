// Device routes (#240): SHARED_DEVICE.md §12.3 with the §14.2 two-household /
// two-device negatives, §14.3 revocation and §14.5 elevation cases. Real
// routes on the D1 harness with real device and person session cookies.

// The route compares an unknown user's PIN against DUMMY_HASH (production cost 12)
// to keep timing uniform. Ten of those at cost 12 can pass jest's 5 s timeout on
// a loaded machine, so this suite swaps in a cost-4 dummy; the logic is unchanged.
jest.mock('@/lib/auth', () => ({
  ...jest.requireActual('@/lib/auth'),
  DUMMY_HASH: require('bcryptjs').hashSync('dummy-password-not-used', 4),
}))

import { useD1 } from '@/__tests__/helpers/d1-harness'
import {
  D1,
  clearsDeviceCookies,
  deviceRequest,
  disableSharedDevice,
  enableSharedDevice,
  errorCode,
  resetClock,
  seedDevices,
  setNow,
  setPassword,
  setPin,
} from '@/__tests__/helpers/device'
import * as me from '../me/route'
import * as today from '../today/route'
import * as refresh from '../session/refresh/route'
import * as elevation from '../elevation/route'
import * as revokeSelf from '../revoke-self/route'
import * as label from '../label/route'

const T0 = new Date('2026-09-26T12:00:00Z')
const PIN = '482913'

describe('device routes', () => {
  const d1 = useD1()
  let fx: ReturnType<typeof seedDevices>

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  beforeEach(() => {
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
    return elevation.POST(deviceRequest({ method: 'POST', cookies, body: { userId, method, secret } }))
  }

  describe('GET /api/device/today and /api/device/me', () => {
    // §14.2 item 5
    // #262: weather is per household, read from that household's cache only.
    // #262 tile on #263 data: household food names like the grocery items above.
    // #158 review: the 50-row cap must not let stale use-by rows (past for
    // this viewer, kept only for zones behind UTC) crowd out valid rows.
    it('without a device cookie: 401 and no data; a person session is not accepted', async () => {
      const res = await today.GET(deviceRequest({ as: 'parentA' }))
      expect(res.status).toBe(401)
      expect(await errorCode(res)).toBe('DEVICE_SESSION_INVALID')
      const onlyRefresh = await me.GET(deviceRequest({ cookies: { fp_device_refresh: fx.d1.refresh } }))
      expect(await errorCode(onlyRefresh)).toBe('DEVICE_ACCESS_EXPIRED')
      expect(clearsDeviceCookies(onlyRefresh)).toBe(false)
      // Neither request touched a device or its sessions.
      expect(d1.all('SELECT last_seen_at FROM "HouseholdDevice" WHERE last_seen_at IS NOT NULL')).toEqual([])
      expect(d1.count('DeviceSession', 'first_used_at IS NOT NULL OR rotated_at IS NOT NULL OR revoked_at IS NOT NULL')).toBe(0)
    })
  })

  // §14.6 item 42 (device routes; the full walk is in the allowlist test)
  it('kill switch off: every device route is 404 even with a valid device cookie', async () => {
    const state = () => ({
      devices: d1.all('SELECT * FROM "HouseholdDevice" ORDER BY id'),
      sessions: d1.all('SELECT * FROM "DeviceSession" ORDER BY id'),
      audits: d1.count('DeviceAuditEvent'),
      rateLimits: d1.count('RateLimitEntry'),
    })
    const before = state()
    disableSharedDevice()
    const cookies = fx.d1.cookies
    for (const res of [
      await me.GET(deviceRequest({ cookies })),
      await today.GET(deviceRequest({ cookies })),
      await refresh.POST(deviceRequest({ method: 'POST', cookies })),
      await elevate(),
      await elevation.DELETE(deviceRequest({ method: 'DELETE', cookies })),
      await revokeSelf.POST(deviceRequest({ method: 'POST', cookies })),
      await label.PATCH(deviceRequest({ method: 'PATCH', cookies, body: { label: 'x' } })),
    ]) {
      expect(res.status).toBe(404)
    }
    // No touch, rotation, elevation, revocation, rename, audit or rate-limit row.
    expect(state()).toEqual(before)
    expect(d1.get('SELECT last_seen_at, label, revoked_at FROM "HouseholdDevice" WHERE id = ?', D1)).toEqual({ last_seen_at: null, label: 'Kitchen tablet', revoked_at: null })
    // Control: the same cookie is a live device session once the switch is on.
    enableSharedDevice()
    expect((await me.GET(deviceRequest({ cookies }))).status).toBe(200)
  })
})
