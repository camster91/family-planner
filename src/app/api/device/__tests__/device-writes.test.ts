// Shared-tablet writes (#274, SHARED_DEVICE.md §9.2, §12.3, §14.2 items 6–7)
// and board setup under elevation (§6.4), on the two-household harness:
// family-A is H1 (tablets D1, D1b), family-B is H2 (tablet D2). Every H2 text
// carries FOREIGN.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)

import { FOREIGN, fakePrisma, writesTo } from '@/__tests__/helpers/two-household'
import {
  D1,
  D1B,
  FAMILY_A,
  FAMILY_B,
  advance,
  clearsDeviceCookies,
  db,
  deviceReq,
  disableSharedDevice,
  enableSharedDevice,
  errorCode,
  resetClock,
  seedDevices,
  setNow,
  setPassword,
  setPin,
} from '@/__tests__/helpers/device'
import { idempotencyRuntime } from '@/lib/idempotency'
import * as elevation from '../elevation/route'
import * as parentRevoke from '../../family/devices/[id]/revoke/route'
import * as tick from '../lists/items/[id]/route'
import * as add from '../lists/[id]/items/route'
import * as complete from '../chores/[id]/complete/route'
import * as undo from '../chores/[id]/uncomplete/route'
import * as settings from '../elevated/board-settings/route'
import * as places from '../elevated/board-settings/places/route'
import * as completionEngine from '@/lib/chore-complete'
import * as memberSubjects from '@/lib/chore-member-subject'
import { openDeviceWrite } from '@/lib/device-writes'
import { HouseholdMemberIdentityConflict } from '@/lib/household-member-lifecycle'

const T0 = new Date('2026-09-26T12:00:00Z')
const TODAY = new Date('2026-09-26T00:00:00Z')
const PIN = '482913'
let seq = 0
const key = () => `k-274-${String(++seq).padStart(4, '0')}-abcdefghijkl`

const params = (id: string) => ({ params: Promise.resolve({ id }) })

function family(id: string) {
  return db.find('family', id)!
}

function allowWrites(familyId = FAMILY_A, on = true) {
  family(familyId).device_writes_enabled = on
}

function addChore(id: string, familyId: string, due: Date, extra: Record<string, unknown> = {}) {
  const f = familyId === FAMILY_A ? 'a' : 'b'
  db.rows('chore').push({
    id,
    family_id: familyId,
    title: familyId === FAMILY_A ? `Home ${id}` : `${FOREIGN} ${id}`,
    description: null,
    points: 10,
    assigned_to: `child-${f}`,
    due_date: due,
    status: 'pending',
    frequency: 'once',
    difficulty: 'easy',
    created_by: `parent-${f}`,
    photo_url: null,
    recurrence_id: null,
    completed_at: null,
    created_at: T0,
    icon: null,
    routine: null,
    routine_order: null,
    ...extra,
  })
}

function audits(type = 'device.member_action') {
  return db.rows('deviceAuditEvent').filter((e) => e.type === type)
}

describe('shared-tablet writes (#274)', () => {
  let fx: ReturnType<typeof seedDevices>

  beforeAll(() => {
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    enableSharedDevice()
    setNow(T0)
    idempotencyRuntime.now = () => new Date()
    idempotencyRuntime.random = () => 0.99
    fx = seedDevices()
    addChore('chore-today-a', FAMILY_A, TODAY)
    addChore('chore-old-a', FAMILY_A, new Date('2026-09-20T00:00:00Z'))
    addChore('chore-today-b', FAMILY_B, TODAY)
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })

  function tickReq(body: unknown, opts: { cookies?: Record<string, string>; k?: string | null } = {}) {
    const headers: Record<string, string> = {}
    if (opts.k !== null) headers['Idempotency-Key'] = opts.k ?? key()
    return deviceReq({ method: 'PATCH', cookies: opts.cookies ?? fx.d1.cookies, headers, body })
  }
  function postReq(body: unknown, opts: { cookies?: Record<string, string>; k?: string | null } = {}) {
    const headers: Record<string, string> = {}
    if (opts.k !== null) headers['Idempotency-Key'] = opts.k ?? key()
    return deviceReq({ method: 'POST', cookies: opts.cookies ?? fx.d1.cookies, headers, body })
  }

  describe('the gate every write passes', () => {
    it('kill switch off: 404 and the device cookies expire, with nothing written', async () => {
      allowWrites()
      disableSharedDevice()
      for (const res of [
        await tick.PATCH(tickReq({ checked: true, actingMemberId: 'child-a' }), params('item-a')),
        await add.POST(postReq({ content: 'Eggs', actingMemberId: 'child-a' }), params('list-a')),
        await complete.POST(postReq({ actingMemberId: 'child-a' }), params('chore-today-a')),
        await undo.POST(postReq({ actingMemberId: 'child-a' }), params('chore-today-a')),
      ]) {
        expect(res.status).toBe(404)
        expect(clearsDeviceCookies(res)).toBe(true)
      }
      expect(db.writes).toEqual([])
    })

    it('a person session is not a device (401) even with the opt-in on', async () => {
      allowWrites()
      const res = await tick.PATCH(
        deviceReq({ method: 'PATCH', as: 'parentA', headers: { 'Idempotency-Key': key() }, body: { checked: true, actingMemberId: 'parent-a' } }),
        params('item-a')
      )
      expect(res.status).toBe(401)
      expect(db.find('listItem', 'item-a')!.checked).toBe(false)
    })
  })
})
