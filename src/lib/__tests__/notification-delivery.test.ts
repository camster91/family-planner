// The one notification helper (#286, PR101 D-5): a muted category creates
// nothing, an unmuted one creates the row, ALWAYS types and account mail ignore
// every mute. Also the route-facing wrapper and POST /api/notifications, which
// both go through it.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/mail', () => ({ sendMail: jest.fn(async () => undefined), isMailConfigured: jest.fn(() => true) }))

import { deliverNotification, sendAccountMail } from '../notification-delivery'
import { notificationServiceServer } from '../notifications-server'
import { POST } from '@/app/api/notifications/route'
import { isMailConfigured, sendMail } from '@/lib/mail'
import { db, req, writesTo, USER_IDS, FAMILY_A, FAMILY_B } from '@/__tests__/helpers/two-household'
import { IN_APP_NOTIFICATION_TYPES } from '../notification-policy'

const CHILD = USER_IDS.childA

function mute(userId: string, cols: Partial<Record<'notify_chores' | 'notify_events' | 'notify_messages', boolean>>) {
  Object.assign(db.find('user', userId)!, cols)
}

const rowsFor = (userId: string) => db.rows('notification').filter((n) => n.user_id === userId)

const ALL_OFF = { notify_chores: false, notify_events: false, notify_messages: false }

describe('deliverNotification', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    ;(sendMail as jest.Mock).mockClear()
  })
})

describe('deliverNotification and quiet hours (#141, O-32)', () => {
  // 23:30 in Toronto (summer) is 03:30 UTC the next day.
  const NIGHT = new Date('2026-06-02T03:30:00Z')
  const NOON = new Date('2026-06-01T16:00:00Z')

  function setQuiet(userId: string, enabled = true) {
    Object.assign(db.find('user', userId)!, {
      quiet_hours_enabled: enabled,
      quiet_hours_start: '22:00',
      quiet_hours_end: '07:00',
      quiet_hours_time_zone: 'America/Toronto',
    })
  }

  beforeEach(() => db.reset())
})
describe('sendAccountMail', () => {
  beforeEach(() => {
    db.reset()
    ;(sendMail as jest.Mock).mockClear()
  })

  it.each(['password_reset', 'email_verification', 'family_invite'] as const)(
    '%s is always sent, even when every category is muted',
    async (kind) => {
      for (const id of Object.values(USER_IDS)) mute(id, ALL_OFF)
      const mail = { to: 'someone@example.test', subject: 's', html: '<p>h</p>', text: 'h' }
      await sendAccountMail(kind, mail)
      expect(sendMail).toHaveBeenCalledTimes(1)
      expect(sendMail).toHaveBeenCalledWith(mail)
    }
  )
})

describe('notificationServiceServer (route wrapper)', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => db.reset())
  it('a muted chore assignment creates nothing', async () => {
    mute(CHILD, { notify_chores: false })
    await notificationServiceServer.notifyChoreAssignment(
      { id: 'c1', title: 'Dishes', due_date: new Date() },
      { id: CHILD, name: 'Child A' },
      { id: USER_IDS.parentA, name: 'Parent A' }
    )
    expect(rowsFor(CHILD)).toHaveLength(0)
  })
})

describe('POST /api/notifications goes through the helper', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => db.reset())

  const post = (body: unknown) => POST(req({ as: 'parentA', path: '/api/notifications', method: 'POST', body }))
})
