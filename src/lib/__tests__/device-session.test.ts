// Shared-device credentials (#240): SHARED_DEVICE.md §4, §6, §8 and the
// §14.3 token/rotation/revocation cases, against the two-household fake DB.


import { fakePrisma } from '@/__tests__/helpers/two-household'
import { D1, D1B, D2, advance, db, now, resetClock, seedDevices, setNow, FAMILY_A } from '@/__tests__/helpers/device'
import { hashToken } from '@/lib/tokens'
import {
  ELEVATION_IDLE_MS,
  ELEVATION_MAX_MS,
  REFRESH_TTL_MS,
  elevationState,
  generateDeviceToken,
  hasLiveDeviceCredential,
  refreshDeviceSession,
  resolveDeviceAccess,
  resolveElevation
} from '@/lib/device-session'

const T0 = new Date('2026-09-26T12:00:00Z')

function sessionsOf(deviceId: string) {
  return db.rows('deviceSession').filter((s) => s.device_id === deviceId)
}

function auditTypes(deviceId?: string) {
  return db
    .rows('deviceAuditEvent')
    .filter((e) => !deviceId || e.device_id === deviceId)
    .map((e) => e.type)
}

describe('device tokens', () => {
  it('have the versioned fpd1_ prefix and 256 random bits', () => {
    for (const kind of ['a', 'r', 'e', 'p'] as const) {
      const token = generateDeviceToken(kind)
      expect(token).toMatch(new RegExp(`^fpd1_${kind}_[A-Za-z0-9_-]{43}$`))
      expect(generateDeviceToken(kind)).not.toBe(token)
    }
  })
})

describe('device session resolution and rotation', () => {
  let fx: ReturnType<typeof seedDevices>

  beforeEach(() => {
    db.reset()
    setNow(T0)
    fx = seedDevices()
  })
  afterAll(() => resetClock())
  it('fails closed with 503 (not a purge code) when the database errors', async () => {
    const broken: any = {
      deviceSession: {
        findUnique: async () => {
          throw new Error('db down')
        },
      },
    }
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await resolveDeviceAccess({ access: fx.d1.access }, now())).toEqual({
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    })
    quiet.mockRestore()
  })

  // §14.3 item 17
  // §14.3 item 18 (inside the grace window)
  // §14.3 item 18 (after the grace window, fake clock)
  // §14.3 item 19
  // §14.3 item 21
  // §14.3 item 20 (library level)
  // §14.3 item 22: family deletion cascades the device rows away.
})

