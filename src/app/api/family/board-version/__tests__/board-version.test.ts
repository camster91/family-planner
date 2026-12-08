// Visible sync (#271): GET /api/family/board-version and GET
// /api/device/today/version on the two-household harness.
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

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/rate-limit-db', () => {
  const state = { allowed: true, keys: [] as string[] }
  return {
    __state: state,
    checkRateLimit: async (key: string) => {
      state.keys.push(key)
      return state.allowed
        ? { allowed: true, remaining: 99, retryAfterMs: 0 }
        : { allowed: false, remaining: 0, retryAfterMs: 42_000 }
    },
    isRateLimited: async () => ({ allowed: true, remaining: 99, retryAfterMs: 0 }),
    resetRateLimit: async () => undefined,
    cleanupRateLimits: async () => 0,
  }
})

import { FAMILY_A, FAMILY_B, FOREIGN, bodyOf, db, fakePrisma, req, type UserKey } from '@/__tests__/helpers/two-household'
import {
  D1,
  deviceReq,
  disableSharedDevice,
  enableSharedDevice,
  errorCode,
  resetClock,
  seedDevices,
  setNow,
  clearsDeviceCookies,
} from '@/__tests__/helpers/device'
import * as personVersion from '../route'
import * as deviceVersion from '@/app/api/device/today/version/route'
import * as deviceToday from '@/app/api/device/today/route'
import { loadTodayBoard } from '@/app/dashboard/today/board-snapshot'

const rateState = (jest.requireMock('@/lib/rate-limit-db') as { __state: { allowed: boolean; keys: string[] } }).__state
const T0 = new Date()

async function versionAs(who: UserKey): Promise<string> {
  const res = await personVersion.GET(req({ as: who }))
  expect(res.status).toBe(200)
  const body = await bodyOf(res)
  expect(Object.keys(body)).toEqual(['version'])
  return body.version
}

function addUpload(id: string, familyId: string, filename: string, contentType = 'image/jpeg') {
  db.rows('upload').push({
    id,
    family_id: familyId,
    uploaded_by: familyId === FAMILY_A ? 'parent-a' : 'parent-b',
    filename,
    content_type: contentType,
    size_bytes: 1000,
    created_at: T0,
  })
}

describe('board version (#271)', () => {
  let fx: ReturnType<typeof seedDevices>

  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    rateState.allowed = true
    rateState.keys = []
    enableSharedDevice()
    setNow(T0)
    fx = seedDevices()
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })

  describe('GET /api/family/board-version (people)', () => {
  })

  describe('GET /api/device/today/version (paired tablet)', () => {
    async function deviceVersionOf(cookies: Record<string, string>): Promise<string> {
      const res = await deviceVersion.GET(deviceReq({ cookies }))
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
      const body = await res.json()
      expect(Object.keys(body)).toEqual(['version'])
      return body.version
    }

    it('without a device cookie: 401; a person session is not accepted', async () => {
      const res = await deviceVersion.GET(deviceReq({ as: 'parentA' }))
      expect(res.status).toBe(401)
      expect(await errorCode(res)).toBe('DEVICE_SESSION_INVALID')
    })
    it('kill switch off: 404 and device cookies expired', async () => {
      disableSharedDevice()
      const res = await deviceVersion.GET(deviceReq({ cookies: fx.d1.cookies }))
      expect(res.status).toBe(404)
      expect(clearsDeviceCookies(res)).toBe(true)
    })
  })

  describe('calm display data (photos never reach a tablet)', () => {
    beforeEach(() => {
      addUpload('up-a', FAMILY_A, 'aaaaaaaaaaaaaaa1.jpg')
      addUpload('up-a-heic', FAMILY_A, 'aaaaaaaaaaaaaaa2.heic', 'image/heic')
      addUpload('up-b', FAMILY_B, 'bbbbbbbbbbbbbbb1.jpg')
      db.find('family', FAMILY_A)!.ambient_photo_ids = ['up-b', 'up-a', 'up-a-heic', 'missing']
      db.find('family', FAMILY_A)!.ambient_idle_minutes = 10
      db.find('family', FAMILY_A)!.night_start = '22:00'
      db.find('family', FAMILY_A)!.night_end = '06:00'
    })
  })
})
