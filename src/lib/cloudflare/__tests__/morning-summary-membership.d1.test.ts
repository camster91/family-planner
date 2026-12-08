// Summary delivery membership boundary (#470) on D1 (ported from the
// PostgreSQL src/lib/__tests__/morning-summary-membership.integration.test.ts).
// Fabricated households and an intercepted transport only.
//
// D1 has no advisory locks to hold across transport: its boundary is the
// daily claim (a guarded UPDATE on family/role/token_version) plus a final
// primary read of the recipient right before mail. The Postgres case that
// probes held pg advisory locks during transport has no D1 equivalent and is
// replaced by "membership changed after the claim sends nothing".
jest.mock('@/lib/mail', () => ({
  ...jest.requireActual('@/lib/mail'),
  sendMail: jest.fn(async () => undefined),
  isMailConfigured: jest.fn(() => true),
}))

import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import type { D1Store } from '@/lib/cloudflare/database'
import { sendMail } from '@/lib/mail'
import { sendD1OptInMail } from '@/lib/notification-delivery'
import { removeD1HouseholdMember } from '../account-deletion'
import { runD1MorningSummary } from '../morning-summary'

const FAMILY = 'summary-binding-home'
const OTHER = 'summary-binding-other'
const ACTOR = 'summary-binding-owner'
const RECIPIENT = 'summary-binding-recipient'
const now = new Date('2026-10-27T12:00:00Z')
const mail = {
  userId: RECIPIENT, familyId: FAMILY,
  recipientContext: { role: 'parent', tokenVersion: 0 },
  subject: 'Fabricated summary', html: '<p>Fixture only</p>', text: 'Fixture only',
}

describe('summary delivery membership boundary on D1 (#470)', () => {
  let d1: SqliteD1

  async function removeAndRejoin(familyId = FAMILY) {
    await removeD1HouseholdMember({ actorId: ACTOR, familyId: FAMILY, targetId: RECIPIENT }, { database: d1.db, now: () => now })
    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', familyId, RECIPIENT)
  }

  /** The store with a hook around the first batch (the daily claim). */
  function aroundClaim(hook: { before?: () => Promise<void>; after?: () => Promise<void> }): D1Store {
    let fired = false
    const base = d1.db
    const wrap = (session: ReturnType<D1Store['withSession']>) => new Proxy(session, {
      get(target, property, receiver) {
        if (property !== 'batch') return Reflect.get(target, property, receiver)
        return async (statements: Parameters<typeof target.batch>[0]) => {
          const first = !fired
          fired = true
          if (first) await hook.before?.()
          const result = await target.batch(statements)
          if (first) await hook.after?.()
          return result
        }
      },
    })
    return new Proxy(base, {
      get(target, property, receiver) {
        if (property === 'withSession') return (...args: Parameters<D1Store['withSession']>) => wrap(target.withSession(...args))
        if (property === 'batch') return wrap(target as unknown as ReturnType<D1Store['withSession']>).batch
        return Reflect.get(target, property, receiver)
      },
    })
  }

  beforeEach(() => {
    jest.restoreAllMocks()
    ;(sendMail as jest.Mock).mockReset().mockResolvedValue(undefined)
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: FAMILY, name: 'Fixture home', invite_code: 'summary-binding-invite' },
      { id: OTHER, name: 'Fixture other', invite_code: 'summary-binding-other-invite' },
    ])
    d1.insert('User', [
      { id: ACTOR, email: 'summary-owner@example.test', name: 'Owner', role: 'parent', family_id: FAMILY },
      { id: RECIPIENT, email: 'summary-recipient@example.test', name: 'Recipient', role: 'parent', family_id: FAMILY,
        email_verified: true, morning_summary_enabled: true, morning_summary_time_zone: 'UTC' },
    ])
    d1.insert('Chore', {
      id: 'summary-binding-chore', family_id: FAMILY, title: 'Fixture chore', assigned_to: ACTOR,
      created_by: ACTOR, status: 'completed', due_date: now,
    })
  })
  afterEach(() => d1.sql.close())

  it('delivers to a current member (control)', async () => {
    expect(await sendD1OptInMail(d1.db, mail, now)).toEqual({ sent: true })
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it.each([FAMILY, OTHER])('rejects a captured summary after removal and rejoin to %s', async (familyId) => {
    await removeAndRejoin(familyId)
    expect(await sendD1OptInMail(d1.db, mail, now)).toEqual({ sent: false, reason: 'membership_changed' })
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('rejects a parent summary after the recipient role changes', async () => {
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'child', RECIPIENT)
    expect(await sendD1OptInMail(d1.db, mail, now)).toEqual({ sent: false, reason: 'membership_changed' })
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('does not claim a day for membership that changed after the initial snapshot', async () => {
    const result = await runD1MorningSummary({ now }, aroundClaim({ before: () => removeAndRejoin() }))
    expect(result.sent).toEqual({ inApp: 0, email: 0 })
    expect(d1.get('SELECT morning_summary_sent_on FROM "User" WHERE id = ?', RECIPIENT)).toEqual({ morning_summary_sent_on: null })
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('rejects both channels after removal/rejoin following the daily claim', async () => {
    const result = await runD1MorningSummary({ now }, aroundClaim({ after: () => removeAndRejoin() }))
    expect(result.sent).toEqual({ inApp: 0, email: 0 })
    expect(d1.count('Notification', 'user_id = ?', RECIPIENT)).toBe(0)
    expect(sendMail).not.toHaveBeenCalled()
    expect((await runD1MorningSummary({ now }, d1.db)).sent).toEqual({ inApp: 0, email: 0 })
  })

  it('keeps the daily claim when transport has an unknown outcome, preventing replay', async () => {
    ;(sendMail as jest.Mock).mockRejectedValueOnce(new Error('Fixture transport interrupted'))
    const logging = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const first = await runD1MorningSummary({ now }, d1.db)
    expect(first.failedRecipients).toBe(1)
    expect((await runD1MorningSummary({ now }, d1.db)).sent).toEqual({ inApp: 0, email: 0 })
    expect(sendMail).toHaveBeenCalledTimes(1)
    logging.mockRestore()
  })
})
