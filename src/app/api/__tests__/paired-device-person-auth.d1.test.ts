// #510 on D1 (ported from the PostgreSQL
// paired-device-person-auth.integration.test.ts): a live paired-device
// credential must not turn a stale person cookie into access to private APIs.
// Real route handlers with real NextRequests, real signed sessions checked
// against the D1 User row, and a real device session in D1.
import { NextRequest } from 'next/server'
import { params, sessionToken, useD1 } from '@/__tests__/helpers/d1-harness'
import { prepareD1DeviceSession } from '@/lib/cloudflare/device-sessions'
import * as familyEvents from '../events/route'
import * as familyFeatures from '../family/features/route'
import * as familyMembers from '../family/members/route'
import * as familyDevices from '../family/devices/route'
import * as budgetCategories from '../budget/categories/route'
import * as files from '../files/[filename]/route'
import * as assistant from '../assistant/route'
import * as deviceMe from '../device/me/route'
import * as logout from '../auth/logout/route'

const FAMILY = 'pdauth-d1-family'
const PARENT = 'pdauth-d1-parent'
const DEVICE = 'pdauth-d1-device'
const MESSAGE = 'pdauth-d1-private-message'
const PRIVATE_CANARY = 'PDAUTH-PRIVATE-CANARY'
const PARENT_EMAIL = 'parent@pdauth-d1.test'
const LABEL = '#510 synthetic tablet'

describe('paired-device person-auth boundary on D1', () => {
  const d1 = useD1()
  const priorShared = process.env.SHARED_DEVICE_ENABLED
  let accessToken = ''
  let refreshToken = ''
  let sessionId = ''

  type RequestOptions = { method?: 'GET' | 'POST'; session?: boolean; device?: boolean; body?: unknown }
  function request(path: string, options: RequestOptions = {}): NextRequest {
    const cookies: string[] = []
    if (options.session !== false) cookies.push(`session_token=${sessionToken(PARENT)}`)
    if (options.device !== false) {
      cookies.push(`fp_device=${accessToken}`)
      cookies.push(`fp_device_refresh=${refreshToken}`)
    }
    const headers = new Headers({ cookie: cookies.join('; ') })
    if (options.body !== undefined) headers.set('content-type', 'application/json')
    return new NextRequest(`http://localhost${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  }
  async function expectDeviceRefusal(response: Response) {
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe('DEVICE_WRITE_NOT_ALLOWED')
    expect(response.headers.get('Cache-Control')).toContain('private, no-store')
  }

  afterAll(() => {
    if (priorShared === undefined) delete process.env.SHARED_DEVICE_ENABLED
    else process.env.SHARED_DEVICE_ENABLED = priorShared
  })

  beforeEach(async () => {
    process.env.SHARED_DEVICE_ENABLED = '1'
    d1.seed.household({ id: FAMILY, name: '#510 synthetic family', members: [{ id: PARENT, role: 'parent', email: PARENT_EMAIL, name: '#510 synthetic parent' }] })
    d1.insert('Message', { id: MESSAGE, family_id: FAMILY, sender_id: PARENT, content: PRIVATE_CANARY })
    d1.insert('HouseholdDevice', { id: DEVICE, family_id: FAMILY, label: LABEL, platform: 'web', created_by: PARENT, confirmed_by: PARENT })
    const issued = prepareD1DeviceSession(d1.db, DEVICE, FAMILY, new Date())
    await d1.db.batch(issued.statements)
    sessionId = issued.tokens.sessionId
    accessToken = issued.tokens.accessToken
    refreshToken = issued.tokens.refreshToken
  })

  it('refuses common-auth and direct-server-user reads before private data is loaded', async () => {
    await expectDeviceRefusal(await familyEvents.GET(request('/api/events')))
    await expectDeviceRefusal(await familyFeatures.GET(request('/api/family/features')))
    await expectDeviceRefusal(await familyMembers.GET(request('/api/family/members')))
    await expectDeviceRefusal(await familyDevices.GET(request('/api/family/devices')))
    await expectDeviceRefusal(await budgetCategories.GET(request('/api/budget/categories')))
    await expectDeviceRefusal(await files.GET(request('/api/files/0000000000000000.jpg'), params({ filename: '0000000000000000.jpg' })))
    await expectDeviceRefusal(
      await assistant.POST(
        request('/api/assistant', {
          method: 'POST',
          body: { messages: [{ role: 'user', content: PRIVATE_CANARY }], localNow: '2026-10-11T12:00:00.000Z', timeZone: 'America/Toronto' },
        }),
      ),
    )
    expect(d1.count('Event', 'family_id = ?', FAMILY)).toBe(0)
  })

  it('refuses a private write before validation and leaves the household unchanged', async () => {
    const response = await familyEvents.POST(
      request('/api/events', {
        method: 'POST',
        body: { title: PRIVATE_CANARY, start_time: '2026-10-11T15:00:00.000Z', end_time: '2026-10-11T16:00:00.000Z', event_type: 'other' },
      }),
    )
    await expectDeviceRefusal(response)
    expect(d1.count('Event', 'family_id = ?', FAMILY)).toBe(0)
    expect(d1.get('SELECT content FROM "Message" WHERE id = ?', MESSAGE)).toEqual({ content: PRIVATE_CANARY })
  })

  it('keeps device DTO access and public logout available with or without a person session', async () => {
    const dto = await deviceMe.GET(request('/api/device/me', { session: false }))
    expect(dto.status).toBe(200)
    const text = JSON.stringify(await dto.json())
    expect(text).toContain(LABEL)
    expect(text).not.toContain(PRIVATE_CANARY)
    expect(text).not.toContain(PARENT_EMAIL)
    expect(text).not.toContain('"family_id"')

    // A paired browser can retain a stale person cookie. Logout remains a
    // deliberate auth-state write so the person session can be cleared.
    const signedOut = await logout.POST(request('/api/auth/logout', { method: 'POST' }))
    expect(signedOut.status).toBe(200)
    expect(await signedOut.json()).toEqual({ success: true, retirement: { mode: 'generation', ownerId: PARENT, throughGeneration: 0 } })
    expect(signedOut.headers.get('set-cookie')).toContain('session_token=')
    expect(d1.get('SELECT token_version FROM "User" WHERE id = ?', PARENT)).toEqual({ token_version: 1 })

    // Logout must not consume or revoke the independent paired-device session.
    expect((await deviceMe.GET(request('/api/device/me', { session: false }))).status).toBe(200)
  })

  it('allows a clean person session while preserving device-only separation', async () => {
    const person = await familyEvents.GET(request('/api/events', { device: false }))
    expect(person.status).toBe(200)
    expect(await person.json()).toMatchObject({ events: [] })
    await expectDeviceRefusal(await familyEvents.GET(request('/api/events', { session: false })))
  })

  it('does not refuse a revoked or fully expired device, but still refuses a live refresh session', async () => {
    d1.run('UPDATE "DeviceSession" SET access_expires_at = ? WHERE id = ?', Date.now() - 1_000, sessionId)
    await expectDeviceRefusal(await familyEvents.GET(request('/api/events')))

    d1.run('UPDATE "DeviceSession" SET refresh_expires_at = ? WHERE id = ?', Date.now() - 1_000, sessionId)
    expect((await familyEvents.GET(request('/api/events'))).status).toBe(200)

    d1.run('UPDATE "DeviceSession" SET access_expires_at = ?, refresh_expires_at = ? WHERE id = ?', Date.now() + 60 * 60 * 1_000, Date.now() + 24 * 60 * 60 * 1_000, sessionId)
    d1.run('UPDATE "HouseholdDevice" SET revoked_at = ? WHERE id = ?', Date.now(), DEVICE)
    expect((await familyEvents.GET(request('/api/events'))).status).toBe(200)
  })

  it('honours the shared-device kill switch for both person and device routes', async () => {
    process.env.SHARED_DEVICE_ENABLED = '0'
    const person = await familyEvents.GET(request('/api/events'))
    expect(person.status).toBe(200)
    expect(await person.json()).toMatchObject({ events: [] })
    expect((await deviceMe.GET(request('/api/device/me', { session: false }))).status).toBe(404)
  })
})
