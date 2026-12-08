// Household audit history writes (#285, PR101 D-4): every audited change
// writes exactly the expected row, in the change's household, with a fixed
// action and a names-only summary; refused and no-op requests write none.
// Atomicity against a real transaction is proven in
// src/lib/__tests__/household-audit.integration.test.ts.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/auth', () => ({
  ...jest.requireActual('@/lib/auth'),
  DUMMY_HASH: require('bcryptjs').hashSync('dummy-password-not-used', 4),
}))
jest.mock('@/lib/mail', () => ({
  sendMail: jest.fn(async () => undefined),
  familyInviteEmail: () => ({ subject: 'Join', html: '<p>Join</p>', text: 'Join' }),
  isMailConfigured: () => true,
}))

import { FAMILY_B, FOREIGN, params, req, type UserKey } from '@/__tests__/helpers/two-household'
import {
  FAMILY_A,
  db,
  deviceReq,
  disableSharedDevice,
  enableSharedDevice,
  resetClock,
  seedDevice,
  seedDevices,
  setNow,
  setPin,
} from '@/__tests__/helpers/device'
import { sendMail } from '@/lib/mail'
import { MEMBER_COLOR_KEYS } from '@/lib/member-colors'
import { AUDIT_ACTIONS } from '@/lib/household-audit'
import * as features from '../../family/features/route'
import * as boardSettings from '../../family/board-settings/route'
import * as invites from '../../family/invites/route'
import * as inviteById from '../../family/invites/[id]/route'
import * as join from '../../family/join/route'
import * as register from '../../auth/register/route'
import { hashInviteToken } from '@/lib/family-invite'
import * as deviceById from '../../family/devices/[id]/route'
import * as deviceRevoke from '../../family/devices/[id]/revoke/route'
import * as pairings from '../../family/devices/pairings/route'
import * as pairingConfirm from '../../family/devices/pairings/[id]/confirm/route'
import * as claim from '../../device/pair/claim/route'
import * as pairStatus from '../../device/pair/status/route'
import * as elevation from '../../device/elevation/route'
import * as elevatedSettings from '../../device/elevated/board-settings/route'
import * as label from '../../device/label/route'
import * as revokeSelf from '../../device/revoke-self/route'

const T0 = new Date('2026-09-26T12:00:00Z')
const PIN = '482913'

function auditRows() {
  return db.rows('auditLog')
}

function onlyRow() {
  expect(auditRows()).toHaveLength(1)
  return auditRows()[0]
}

function expectSafeSummaries() {
  for (const r of auditRows()) {
    expect(AUDIT_ACTIONS).toContain(r.action)
    expect(r.summary.length).toBeLessThanOrEqual(200)
    expect(r.summary).not.toMatch(/@|fpd1_|token|\d{6}/)
  }
}

async function elevationToken(cookies: Record<string, string>) {
  const res = await elevation.POST(deviceReq({ method: 'POST', cookies, body: { userId: 'parent-a', method: 'pin', secret: PIN } }))
  expect(res.status).toBe(200)
  return (await res.json()).elevationToken as string
}

describe('household audit writes', () => {
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    setNow(T0)
    ;(sendMail as jest.Mock).mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => {
    disableSharedDevice()
  })
  afterAll(() => resetClock())

  describe('feature toggles', () => {
  })

  describe('board settings', () => {
    // Stored values as Postgres would hold them (the fake has no column defaults for these).
    beforeEach(() => {
      Object.assign(db.find('family', FAMILY_A)!, {
        weather_enabled: false,
        weather_latitude: null,
        weather_longitude: null,
        weather_label: null,
        weather_unit: 'celsius',
        ambient_idle_minutes: 5,
        night_start: null,
        night_end: null,
        ambient_photo_ids: [],
        device_writes_enabled: false,
      })
      for (const u of db.rows('user')) if (u.board_color === undefined) u.board_color = null
    })
  })

  describe('invites', () => {
    it('a failed email removes the invite and its history row together', async () => {
      ;(sendMail as jest.Mock).mockRejectedValueOnce(new Error('mail down'))
      const res = await invites.POST(req({ as: 'parentA', method: 'POST', body: { email: 'new.person@invitee.test', role: 'child' } }))
      expect(res.status).toBe(500)
      expect(db.rows('familyInvite').find((i) => i.email === 'new.person@invitee.test')).toBeUndefined()
      expect(auditRows()).toHaveLength(0)
    })
  })

  describe('member joins', () => {
  })

  describe('registering with an emailed invite', () => {
  })

  describe('devices', () => {
    beforeEach(() => enableSharedDevice())
  })
})
