// Parent device management and pairing (#240): SHARED_DEVICE.md §5, §12.1,
// §12.2 with §14.2 items 8–10, §14.4 and §14.6 item 39. Real routes on the
// D1 harness with real person session cookies.

import { params, useD1 } from '@/__tests__/helpers/d1-harness'
import type { UserKey } from '@/__tests__/helpers/two-household'
import {
  D1,
  deviceRequest,
  disableSharedDevice,
  enableSharedDevice,
  errorCode,
  resetClock,
  seedDeviceHouseholds,
  seedDevices,
  setNow,
} from '@/__tests__/helpers/device'
import * as deviceById from '../[id]/route'
import * as deviceRevoke from '../[id]/revoke/route'
import * as pairings from '../pairings/route'

const T0 = new Date('2026-09-26T12:00:00Z')

async function createPairing(as: UserKey = 'parentA', label = 'Kitchen tablet') {
  const res = await pairings.POST(deviceRequest({ method: 'POST', as, body: { label } }))
  return { res, body: await res.json() }
}

describe('shared-device pairing and management', () => {
  const d1 = useD1()
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    enableSharedDevice()
    setNow(T0)
    seedDeviceHouseholds()
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })
  describe('pairing codes', () => {
    // §14.4 item 26
    // §14.4 item 25 (fake DB; the real-Postgres race is in device.integration.test.ts)
    // §14.4 item 27 (live codes)
    // §14.4 item 27 (capacity)
    // §7 "Replace" (#241 review): works at the limit, revokes atomically at issue.
    // §14.4 item 28
    it('rejects labels outside 1–40 characters', async () => {
      expect((await createPairing('parentA', '')).res.status).toBe(400)
      expect((await createPairing('parentA', 'x'.repeat(41))).res.status).toBe(400)
      expect(d1.count('DevicePairing')).toBe(0)
      // Control: a valid label issues a code.
      expect((await createPairing('parentA', 'Kitchen tablet')).res.status).toBe(201)
      expect(d1.count('DevicePairing', 'family_id = ?', 'family-A')).toBe(1)
    })
  })

  // §14.2 items 8 and 9, §14.4 item 30
  // §14.4 item 31
  describe('rate limits (documented counts, Retry-After)', () => {
    async function expect429(res: any) {
      expect(res.status).toBe(429)
      expect(await errorCode(res)).toBe('RATE_LIMITED')
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0)
    }

    it('rename/revoke: 30 per parent per hour', async () => {
      seedDevices()
      for (let i = 0; i < 30; i++) {
        const res = await deviceById.PATCH(deviceRequest({ method: 'PATCH', as: 'parentA', body: { label: `L${i}` } }), params({ id: D1 }))
        expect(res.status).toBe(200)
      }
      expect(d1.get('SELECT label FROM "HouseholdDevice" WHERE id = ?', D1)).toEqual({ label: 'L29' })
      await expect429(await deviceRevoke.POST(deviceRequest({ method: 'POST', as: 'parentA', body: {} }), params({ id: D1 })))
      expect(d1.get('SELECT revoked_at FROM "HouseholdDevice" WHERE id = ?', D1)).toEqual({ revoked_at: null })
      expect(d1.count('DeviceSession', 'device_id = ? AND revoked_at IS NOT NULL', D1)).toBe(0)
    })
  })
})
