// Undo token for a review-first import (#270): an HMAC bound to the caller,
// household, ids and time (forged, another person's or expired tokens are
// refused). Pure: no database. The commit and undo routes themselves (one
// batch under a required Idempotency-Key, replay, roles, two households, undo
// never reaching a hand-made event) run on D1 in commit.d1.test.ts.

import { EVENT_IMPORT_UNDO_WINDOW_MS } from '@/lib/event-import'
import { signUndoToken, verifyUndoToken } from '@/lib/event-import-commit'

describe('undo token', () => {
  const actor = { userId: 'u1', familyId: 'f1' }
  it('round-trips and binds user, household and time', () => {
    const now = Date.now()
    const t = signUndoToken({ ...actor, eventIds: ['b', 'a'], createdAt: now })
    expect(verifyUndoToken(t, actor, now)).toEqual({ ok: true, eventIds: ['a', 'b'], createdAt: now })
    expect(verifyUndoToken(t, { ...actor, userId: 'u2' }, now)).toEqual({ ok: false, reason: 'invalid' })
    expect(verifyUndoToken(t, { ...actor, familyId: 'f2' }, now)).toEqual({ ok: false, reason: 'invalid' })
    expect(verifyUndoToken(t, actor, now + EVENT_IMPORT_UNDO_WINDOW_MS + 1)).toEqual({ ok: false, reason: 'expired' })
    expect(verifyUndoToken(t, actor, now - 5 * 60 * 1000)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('depends on the server secret', () => {
    const now = Date.now()
    const t = signUndoToken({ ...actor, eventIds: ['a'], createdAt: now })
    const auth = require('@/lib/auth')
    const spy = jest.spyOn(auth, 'getJwtSecret').mockReturnValue('another-secret-another-secret-xx')
    try {
      expect(verifyUndoToken(t, actor, now)).toEqual({ ok: false, reason: 'invalid' })
    } finally {
      spy.mockRestore()
    }
  })
})
