// The one notification helper (#286, PR101 D-5): a muted category creates
// nothing, an unmuted one creates the row, ALWAYS types and account mail ignore
// every mute. Also the route-facing wrapper, which goes through it. On the D1
// harness: preferences are the real User columns, rows the real Notification
// table.

jest.mock('@/lib/mail', () => ({ sendMail: jest.fn(async () => undefined), isMailConfigured: jest.fn(() => true) }))

import { sendAccountMail } from '../notification-delivery'
import { notificationServiceServer } from '../notifications-server'
import { sendMail } from '@/lib/mail'
import { useD1 } from '@/__tests__/helpers/d1-harness'
import { USER_IDS, FAMILY_A, FAMILY_B } from '@/__tests__/helpers/two-household'

const CHILD = USER_IDS.childA

describe('notification delivery on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({ id: FAMILY_A, members: [{ id: USER_IDS.parentA, name: 'Parent A' }, { id: USER_IDS.teenA, role: 'teen' }, { id: CHILD, role: 'child', name: 'Child A' }] })
    d1.seed.household({ id: FAMILY_B, members: [{ id: USER_IDS.parentB }, { id: USER_IDS.childB, role: 'child' }] })
    d1.seed.user({ id: USER_IDS.loner, family_id: null })
  })

  function mute(userId: string, cols: Partial<Record<'notify_chores' | 'notify_events' | 'notify_messages', boolean>>) {
    for (const [column, on] of Object.entries(cols)) {
      expect(d1.run(`UPDATE "User" SET "${column}" = ? WHERE id = ?`, on, userId)).toBe(1)
    }
  }

  const rowsFor = (userId: string) => d1.all('SELECT * FROM "Notification" WHERE user_id = ?', userId)

  const ALL_OFF = { notify_chores: false, notify_events: false, notify_messages: false }
  describe('sendAccountMail', () => {
    beforeEach(() => {
      ;(sendMail as jest.Mock).mockClear()
    })

    it.each(['password_reset', 'email_verification', 'family_invite'] as const)(
      '%s is always sent, even when every category is muted',
      async (kind) => {
        for (const id of Object.values(USER_IDS)) mute(id, ALL_OFF)
        expect(d1.count('User', 'notify_chores = 1 OR notify_events = 1 OR notify_messages = 1')).toBe(0)
        const mail = { to: 'someone@example.test', subject: 's', html: '<p>h</p>', text: 'h' }
        await sendAccountMail(kind, mail)
        expect(sendMail).toHaveBeenCalledTimes(1)
        expect(sendMail).toHaveBeenCalledWith(mail)
        // Account mail is mail only: no in-app row for anyone.
        expect(d1.count('Notification')).toBe(0)
      }
    )
  })

  describe('notificationServiceServer (route wrapper)', () => {
    beforeAll(() => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined)
    })

    const assign = () =>
      notificationServiceServer.notifyChoreAssignment(
        { id: 'c1', family_id: FAMILY_A, title: 'Dishes', due_date: new Date() },
        { id: CHILD, name: 'Child A' },
        { id: USER_IDS.parentA, name: 'Parent A' }
      )

    it('a muted chore assignment creates nothing', async () => {
      mute(CHILD, { notify_chores: false })
      await assign()
      expect(rowsFor(CHILD)).toHaveLength(0)
      expect(d1.count('Notification')).toBe(0)

      // Control: unmuted, the same call creates exactly the child's row.
      mute(CHILD, { notify_chores: true })
      await assign()
      expect(rowsFor(CHILD)).toEqual([expect.objectContaining({ user_id: CHILD, type: 'chore', title: 'New Chore Assigned' })])
      expect(d1.count('Notification')).toBe(1)
    })
  })
})
