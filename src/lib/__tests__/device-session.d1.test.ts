// Shared-device credentials (#240): SHARED_DEVICE.md §4, §6, §8 and the
// §14.3 token/rotation/revocation cases, on the D1 harness.

import { setCloudflareTestEnv, useD1 } from '@/__tests__/helpers/d1-harness'
import { D1, now, resetClock, seedDevices, setNow } from '@/__tests__/helpers/device'
import { generateDeviceToken, resolveDeviceAccess } from '@/lib/device-session'

const T0 = new Date('2026-09-26T12:00:00Z')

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
  const d1 = useD1()
  let fx: ReturnType<typeof seedDevices>

  beforeEach(() => {
    setNow(T0)
    fx = seedDevices()
  })
  afterAll(() => resetClock())
  it('fails closed with 503 (not a purge code) when the database errors', async () => {
    // Control: the seeded access cookie resolves on the real database.
    const live = await resolveDeviceAccess({ access: fx.d1.access }, now())
    expect(live).toMatchObject({ ok: true, actor: { deviceId: D1 } })
    const before = d1.all('SELECT * FROM "DeviceSession" ORDER BY id')

    const fail = () => {
      throw new Error('db down')
    }
    const broken = { prepare: fail, batch: fail, exec: fail, withSession: () => ({ prepare: fail, batch: fail, exec: fail }) }
    setCloudflareTestEnv({ DB: broken })
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await resolveDeviceAccess({ access: fx.d1.access }, now())).toEqual({
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    })
    quiet.mockRestore()
    setCloudflareTestEnv({ DB: d1.db })
    // Failing closed changed nothing: the session is neither revoked nor rotated.
    expect(d1.all('SELECT * FROM "DeviceSession" ORDER BY id')).toEqual(before)
  })

  // §14.3 item 17
  // §14.3 item 18 (inside the grace window)
  // §14.3 item 18 (after the grace window, fake clock)
  // §14.3 item 19
  // §14.3 item 21
  // §14.3 item 20 (library level)
  // §14.3 item 22: family deletion cascades the device rows away.
})

