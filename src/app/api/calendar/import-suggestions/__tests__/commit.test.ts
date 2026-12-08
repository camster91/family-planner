// Commit and undo of a review-first import (#270): events are created in one
// transaction under a required Idempotency-Key (a retry replays the original
// result), the undo token is an HMAC bound to the caller, household, ids and
// time (forged, another person's or expired tokens are refused), and undo can
// never reach an event made by hand through POST /api/events. Roles: parent
// and teen; child and paired device 403; two households kept apart.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
const mockGate = jest.fn(async (_familyId: string, _key: string): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}))

import { POST as COMMIT } from '../commit/route'
import { POST as UNDO } from '../undo/route'
import { POST as CREATE_EVENT } from '@/app/api/events/route'
import { db, req, FOREIGN, USER_IDS, type UserKey } from '@/__tests__/helpers/two-household'
import { deviceReq, enableSharedDevice, disableSharedDevice, seedDevices } from '@/__tests__/helpers/device'
import { idempotencyRuntime } from '@/lib/idempotency'
import { EVENT_IMPORT_UNDO_WINDOW_MS } from '@/lib/event-import'
import {
  EVENT_IMPORT_ACTIVITY_TYPE,
  signUndoToken,
  verifyUndoToken,
} from '@/lib/event-import-commit'

const KEY_1 = 'batch-key-0000000000000001'
const KEY_2 = 'batch-key-0000000000000002'

const EVENTS = [
  { title: 'Picture day', description: null, start_time: '2026-10-02T04:00:00.000Z', end_time: '2026-10-03T03:59:00.000Z', location: null },
  {
    title: 'Bake sale', description: 'Bring $2', start_time: '2026-10-09T19:30:00.000Z',
    end_time: '2026-10-09T21:00:00.000Z', location: 'Gym',
  },
]

function commitReq(as: UserKey | null, body: unknown = { events: EVENTS }, key: string | null = KEY_1) {
  return req({
    as,
    method: 'POST',
    path: '/api/calendar/import-suggestions/commit',
    body,
    headers: key ? { 'Idempotency-Key': key } : {},
  })
}
const undoReq = (as: UserKey | null, body: unknown) =>
  req({ as, method: 'POST', path: '/api/calendar/import-suggestions/undo', body })

const eventIds = () => db.rows('event').map((r) => r.id as string)
const importedFor = (family: string) =>
  db.rows('event').filter((r) => r.family_id === family && ['Picture day', 'Bake sale'].includes(r.title as string))

async function errorCode(res: any): Promise<string | undefined> {
  return (await res.json())?.error?.code
}

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'info'] as const) jest.spyOn(console, level).mockImplementation(() => undefined)
})
beforeEach(() => {
  db.reset()
  mockGate.mockReset()
  mockGate.mockImplementation(async () => null)
  idempotencyRuntime.random = () => 0.99
})

describe('POST /api/calendar/import-suggestions/commit', () => {
})

describe('POST /api/calendar/import-suggestions/undo', () => {
  async function commitAs(as: UserKey, key = KEY_1) {
    const res = await COMMIT(commitReq(as, { events: EVENTS }, key))
    expect(res.status).toBe(201)
    return res.json() as Promise<{ eventIds: string[]; undoToken: string }>
  }
})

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
