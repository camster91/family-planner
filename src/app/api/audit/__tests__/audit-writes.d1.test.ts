// Household audit history writes (#285, PR101 D-4) on the D1 harness: every
// audited change writes exactly the expected row, in the change's household;
// refused and failed requests write none. Atomicity of the audit row with its
// change through the real routes is proven in
// src/lib/__tests__/household-audit.d1.test.ts.

jest.mock('@/lib/mail', () => ({
  sendMail: jest.fn(async () => undefined),
  familyInviteEmail: () => ({ subject: 'Join', html: '<p>Join</p>', text: 'Join' }),
  isMailConfigured: () => true,
}))

import { routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { sendMail } from '@/lib/mail'
import * as invites from '../../family/invites/route'

const FAMILY_A = 'family-A'
const FAMILY_B = 'family-B'

describe('household audit writes', () => {
  const d1 = useD1()

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    ;(sendMail as jest.Mock).mockReset().mockResolvedValue(undefined)
    d1.seed.household({ id: FAMILY_A, members: [{ id: 'parent-a', role: 'parent', name: 'Parent A' }] })
    d1.seed.household({ id: FAMILY_B, members: [{ id: 'parent-b', role: 'parent', name: 'Parent B' }] })
  })

  describe('invites', () => {
    const invite = (email: string) =>
      invites.POST(routeRequest('/api/family/invites', { as: 'parent-a', body: { email, role: 'child' }, headers: { 'x-forwarded-for': '203.0.113.40' } }))

    it('a delivered invite writes one history row in its own household', async () => {
      const res = await invite('first.person@invitee.test')
      expect(res.status).toBe(200)
      const id = d1.get<{ id: string }>('SELECT id FROM "FamilyInvite" WHERE email = ?', 'first.person@invitee.test')!.id
      expect(d1.all('SELECT family_id, actor_user_id, action, target_id FROM "AuditLog"')).toEqual([
        { family_id: FAMILY_A, actor_user_id: 'parent-a', action: 'invite.created', target_id: id },
      ])
    })

    it('a failed email removes the invite and its history row together', async () => {
      ;(sendMail as jest.Mock).mockRejectedValueOnce(new Error('mail down'))
      const res = await invite('new.person@invitee.test')
      expect(res.status).toBe(500)
      expect(sendMail).toHaveBeenCalledTimes(1)
      expect(d1.count('FamilyInvite', 'email = ?', 'new.person@invitee.test')).toBe(0)
      expect(d1.count('AuditLog')).toBe(0)
    })
  })
})
