// Visible sync (#271): GET /api/family/board-version and GET
// /api/device/today/version on the D1 harness.
//
// - every person role of a household may read its own board's version, and
//   nothing else (the body is `{ version }` only);
// - the version moves when the caller's household changes what the board
//   shows, and never because of the other household;
// - it matches the version the full board carries (page and device DTO);
// - a paired tablet is refused on the person route with the shared refusal
//   policy (403 DEVICE_WRITE_NOT_ALLOWED) and uses its own route, with the
//   device's household only, kill switch 404, no cookie 401;
// - both routes are rate limited;
// - photos (person only) move the person version, never the device one.

import { snapshotRows, useD1 } from '@/__tests__/helpers/d1-harness'
import {
  clearsDeviceCookies,
  deviceRequest,
  disableSharedDevice,
  enableSharedDevice,
  errorCode,
  resetClock,
  seedDevices,
  setNow,
} from '@/__tests__/helpers/device'
import * as deviceVersion from '@/app/api/device/today/version/route'

const T0 = new Date()

describe('board version (#271)', () => {
  const d1 = useD1()
  let fx: ReturnType<typeof seedDevices>

  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    enableSharedDevice()
    setNow(T0)
    fx = seedDevices()
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })

  describe('GET /api/device/today/version (paired tablet)', () => {
    it('without a device cookie: 401; a person session is not accepted', async () => {
      const before = snapshotRows(d1, { except: ['RateLimitEntry'] })
      const res = await deviceVersion.GET(deviceRequest({ as: 'parentA', path: '/api/device/today/version' }))
      expect(res.status).toBe(401)
      expect(await errorCode(res)).toBe('DEVICE_SESSION_INVALID')
      expect(snapshotRows(d1, { except: ['RateLimitEntry'] })).toEqual(before)
    })

    it('kill switch off: 404 and device cookies expired', async () => {
      disableSharedDevice()
      const before = snapshotRows(d1, { except: ['RateLimitEntry'] })
      const res = await deviceVersion.GET(deviceRequest({ cookies: fx.d1.cookies, path: '/api/device/today/version' }))
      expect(res.status).toBe(404)
      expect(clearsDeviceCookies(res)).toBe(true)
      expect(snapshotRows(d1, { except: ['RateLimitEntry'] })).toEqual(before)
    })
  })
})
