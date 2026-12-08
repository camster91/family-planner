// Calendar subscription import persistence on D1 (#232; ported from the
// PostgreSQL src/lib/calendar-import/__tests__/sync.integration.test.ts): the
// production syncSubscription D1 branch (syncD1CalendarSubscription) imports
// idempotently, the unique occurrence key refuses a duplicate row, another
// household cannot sync or remove the subscription, and removal deletes only
// its own imported events. Only the feed fetch is stubbed.
import { useD1 } from '@/__tests__/helpers/d1-harness'
import { syncSubscription } from '@/lib/calendar-import/sync'
import { encryptSecret } from '@/lib/secret-box'
import { deleteD1CalendarSubscription } from '../calendar-subscriptions'

const familyId = 'calimport-d1-family'
const otherFamilyId = 'calimport-d1-family-2'
const parentId = 'calimport-d1-parent'
const otherParentId = 'calimport-d1-parent-2'
const NOW = new Date('2026-09-15T12:00:00Z')
const FEED = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:club@school.test',
  'DTSTART;TZID=America/Toronto:20260921T153000', 'DTEND;TZID=America/Toronto:20260921T163000',
  'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Robotics club', 'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n')

describe('calendar import persistence on D1', () => {
  const d1 = useD1()
  const actor = (userId: string, family: string) => ({ userId, familyId: family, role: 'parent', generation: 0 })

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    d1.seed.household({ id: familyId, features: { calendar: true }, members: [{ id: parentId, role: 'parent' }] })
    d1.seed.household({ id: otherFamilyId, features: { calendar: true }, members: [{ id: otherParentId, role: 'parent' }] })
  })
  afterEach(() => jest.restoreAllMocks())

  it('imports idempotently, enforces the unique key, and removal deletes only its events', async () => {
    d1.insert('CalendarSubscription', { id: 'calimport-d1-sub', family_id: familyId, name: 'School', url_enc: encryptSecret('https://cal.example.com/a.ics'), created_by: parentId })
    d1.insert('Event', { id: 'calimport-d1-local', family_id: familyId, title: 'Local', start_time: new Date('2026-09-22T12:00:00Z'), end_time: new Date('2026-09-22T13:00:00Z'), created_by: parentId })
    const fetchImpl = jest.fn(async () => new Response(FEED, { status: 200 }))
    const opts = { now: NOW, assertUrl: async () => undefined, fetchImpl }

    expect(await syncSubscription('calimport-d1-sub', familyId, opts)).toMatchObject({ status: 'ok', created: 3 })
    expect(await syncSubscription('calimport-d1-sub', familyId, opts)).toMatchObject({ created: 0, updated: 0 })
    expect(d1.count('Event', 'source_subscription_id = ?', 'calimport-d1-sub')).toBe(3)

    // The unique index rejects a duplicate occurrence row outright.
    const one = d1.get<{ start_time: number; end_time: number; source_uid: string; source_occurrence_start: number }>(
      'SELECT start_time, end_time, source_uid, source_occurrence_start FROM "Event" WHERE source_subscription_id = ? LIMIT 1', 'calimport-d1-sub')!
    expect(() => d1.insert('Event', {
      id: 'calimport-d1-dup', family_id: familyId, title: 'dup', start_time: one.start_time, end_time: one.end_time, created_by: parentId,
      source_subscription_id: 'calimport-d1-sub', source_uid: one.source_uid, source_occurrence_start: one.source_occurrence_start,
    })).toThrow()

    // Wrong family: nothing happens.
    const calls = fetchImpl.mock.calls.length
    expect(await syncSubscription('calimport-d1-sub', otherFamilyId, opts)).toBeNull()
    expect(fetchImpl.mock.calls.length).toBe(calls)
    expect(await deleteD1CalendarSubscription(actor(otherParentId, otherFamilyId), 'calimport-d1-sub', d1.db)).toEqual({ kind: 'data', value: null })
    expect(d1.count('Event', 'source_subscription_id = ?', 'calimport-d1-sub')).toBe(3)

    expect(await deleteD1CalendarSubscription(actor(parentId, familyId), 'calimport-d1-sub', d1.db)).toEqual({ kind: 'data', value: { removedEvents: 3 } })
    expect(d1.count('Event', 'id = ?', 'calimport-d1-local')).toBe(1)
    expect(d1.count('CalendarSubscription', 'id = ?', 'calimport-d1-sub')).toBe(0)
  })
})
