// Parent device management and pairing (#240): SHARED_DEVICE.md §5, §12.1,
// §12.2 with §14.2 items 8–10, §14.4 and §14.6 item 39.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)

import { FOREIGN, params, type UserKey } from '@/__tests__/helpers/two-household'
import {
  D1,
  FAMILY_A,
  FAMILY_B,
  advance,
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
} from '@/__tests__/helpers/device'
import { hashToken } from '@/lib/tokens'
import * as devices from '../route'
import * as deviceById from '../[id]/route'
import * as deviceRevoke from '../[id]/revoke/route'
import * as deviceEvents from '../[id]/events/route'
import * as pairings from '../pairings/route'
import * as pairingById from '../pairings/[id]/route'
import * as pairingConfirm from '../pairings/[id]/confirm/route'
import * as claim from '../../../device/pair/claim/route'
import * as status from '../../../device/pair/status/route'
import * as me from '../../../device/me/route'
import * as elevationPin from '../../../users/elevation-pin/route'

const T0 = new Date('2026-09-26T12:00:00Z')

async function createPairing(as: UserKey = 'parentA', label = 'Kitchen tablet') {
  const res = await pairings.POST(deviceReq({ method: 'POST', as, body: { label } }))
  return { res, body: await res.json() }
}

async function claimCode(code: string, body: Record<string, unknown> = {}, ip?: string) {
  const res = await claim.POST(deviceReq({ method: 'POST', ip, body: { code, platform: 'android', appVersion: '1.0', ...body } }))
  return { res, body: await res.json() }
}

async function pollStatus(claimToken: string, cookies: Record<string, string> = {}) {
  return status.POST(deviceReq({ method: 'POST', cookies, body: { claimToken } }))
}

async function confirm(pairingId: string, digits: string, as: UserKey = 'parentA') {
  return pairingConfirm.POST(deviceReq({ method: 'POST', as, body: { digits } }), params({ id: pairingId }))
}

/** Parent creates, tablet claims, parent confirms. Returns the claim token. */
async function pairUpTo(stage: 'claimed' | 'confirmed', as: UserKey = 'parentA') {
  const created = await createPairing(as)
  const claimed = await claimCode(created.body.code)
  if (stage === 'confirmed') expect((await confirm(created.body.pairingId, claimed.body.confirmDigits, as)).status).toBe(200)
  return { pairingId: created.body.pairingId as string, claimToken: claimed.body.claimToken as string, digits: claimed.body.confirmDigits as string }
}

function wrongDigits(d: string) {
  return d === '0000' ? '0001' : '0000'
}

describe('shared-device pairing and management', () => {
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    enableSharedDevice()
    setNow(T0)
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })

  describe('full pairing flow', () => {
    // §14.2 item 10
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
    })
  })

  // §14.2 items 8 and 9, §14.4 item 30
  describe('household isolation and roles', () => {
  })

  describe('device list, rename, revoke, events', () => {
  })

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
        await deviceById.PATCH(deviceReq({ method: 'PATCH', as: 'parentA', body: { label: `L${i}` } }), params({ id: D1 }))
      }
      await expect429(await deviceRevoke.POST(deviceReq({ method: 'POST', as: 'parentA', body: {} }), params({ id: D1 })))
      expect(db.find('householdDevice', D1)!.revoked_at).toBeNull()
    })
  })

  describe('PUT/DELETE /api/users/elevation-pin', () => {
    // Each PUT runs a real cost-12 bcrypt compare and hash (bcryptjs, pure JS).
    // The longer tests do up to ten of them, which can pass Jest's 5 s default
    // when the full suite is running in parallel.
    jest.setTimeout(30_000)
    beforeEach(() => setPassword('parentA', 'parent-a-password'))

    const put = (body: unknown) => elevationPin.PUT(deviceReq({ method: 'PUT', as: 'parentA', body }))
  })
})
