// In-app event reminders on D1 (ported from the PostgreSQL
// src/lib/__tests__/event-reminders.integration.test.ts): written once on an
// inbox read, private to the household, and never replayed. The workerd smoke
// fixture scripts/cloudflare/fixtures/event-reminders.ts covers the same core;
// this suite also runs in `npm test` and adds the saved-zone fallback, short
// and widened lead times and the ten-per-read cap.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { EVENT_REMINDERS_READY_ENV } from '@/lib/event-reminders'
import { EVENT_PEOPLE_READY_ENV } from '@/lib/event-participants'
import { readD1ReminderLeadHours, writeD1DueEventReminders, writeD1ReminderLeadHours } from '../event-reminders'

const A = 'remind-d1-family-a', B = 'remind-d1-family-b'
const P = 'remind-d1-parent', T = 'remind-d1-teen', F = 'remind-d1-foreign', KID = 'remind-d1-kid'
const TZ = 'America/Toronto', HOUR = 3_600_000
const now = new Date('2026-06-10T16:00:00.000Z') // noon in Toronto
const parent = { userId: P, generation: 0 }, teen = { userId: T, generation: 0 }, foreign = { userId: F, generation: 0 }
type Inbox = { title: string; message: string; type: string; read: number; action_url: string | null }

describe('event reminders on D1', () => {
  let d1: SqliteD1
  const write = (actor: typeof parent, zone: string | null, at = now) => writeD1DueEventReminders(actor, zone, at, d1.db)
  const event = (id: string, startsInMs: number, title = 'Swim', family = A, by = P) =>
    d1.insert('Event', { id, family_id: family, title, created_by: by, start_time: new Date(now.getTime() + startsInMs), end_time: new Date(now.getTime() + startsInMs + HOUR) })
  const inbox = (userId: string) => d1.all<Inbox>('SELECT title, message, type, read, action_url FROM "Notification" WHERE user_id = ? ORDER BY created_at, id', userId)
  const refused = (sql: string) => {
    try { d1.run(sql); return false } catch { return true }
  }

  beforeEach(() => {
    process.env[EVENT_REMINDERS_READY_ENV] = '1'
    process.env[EVENT_PEOPLE_READY_ENV] = '1'
    d1 = createSqliteD1()
    d1.insert('Family', [{ id: A, name: 'Remind A', invite_code: A }, { id: B, name: 'Remind B', invite_code: B }])
    d1.insert('User', [
      { id: P, email: 'remind-d1-parent@example.test', name: 'Parent', role: 'parent', family_id: A, created_at: new Date(1) },
      { id: T, email: 'remind-d1-teen@example.test', name: 'Teen', role: 'teen', family_id: A, created_at: new Date(2) },
      { id: F, email: 'remind-d1-foreign@example.test', name: 'Foreign', role: 'parent', family_id: B, created_at: new Date(3) },
    ])
    d1.insert('HouseholdMember', { id: KID, family_id: A, name: 'Kid', role: 'child' })
  })
  afterEach(() => d1.sql.close())
  afterAll(() => {
    delete process.env[EVENT_REMINDERS_READY_ENV]
    delete process.env[EVENT_PEOPLE_READY_ENV]
  })

  it('writes nothing when the capability is off, the zone is unknown or the session is stale', async () => {
    event('remind-d1-e1', 2 * HOUR)
    process.env[EVENT_REMINDERS_READY_ENV] = '0'
    expect(await write(parent, TZ)).toBe(0)
    process.env[EVENT_REMINDERS_READY_ENV] = '1'
    expect(await write(parent, 'Mars/Olympus')).toBe(0)
    expect(await write(parent, null)).toBe(0)
    expect(await write({ userId: P, generation: 7 }, TZ)).toBe(0)
    expect(inbox(P)).toHaveLength(0)
    expect(d1.count('EventReminder', 'family_id = ?', A)).toBe(0)
    // A saved zone stands in when the browser sends none.
    d1.run('UPDATE "User" SET quiet_hours_time_zone = ? WHERE id = ?', 'Europe/Paris', P)
    expect(await write(parent, null)).toBe(1)
    expect(inbox(P)[0].message).toBe('Today at 8:00 PM')
  })

  it('reminds once for an event starting within a day, in local time, with a link to it', async () => {
    event('remind-d1-soon', 2 * HOUR, '  Swim   lesson ')
    event('remind-d1-tomorrow', 20 * HOUR, 'Brunch')
    event('remind-d1-later', 25 * HOUR, 'Too far')
    event('remind-d1-started', -HOUR / 2, 'Already on')
    expect(await write(parent, TZ)).toBe(2)
    expect(inbox(P).map(({ title, message, type, read, action_url }) => ({ title, message, type, read, action_url })).sort((a, b) => a.message.localeCompare(b.message))).toEqual([
      { title: 'Coming up: Swim lesson', message: 'Today at 2:00 PM', type: 'event', read: 0, action_url: '/dashboard/calendar?focus=remind-d1-soon' },
      { title: 'Coming up: Brunch', message: 'Tomorrow at 8:00 AM', type: 'event', read: 0, action_url: '/dashboard/calendar?focus=remind-d1-tomorrow' },
    ])
    // Read again, at once and in a race: nothing new. Each account has its own.
    expect(await Promise.all([write(parent, TZ), write(parent, TZ)])).toEqual([0, 0])
    expect(await write(teen, TZ)).toBe(2)
    expect(inbox(P)).toHaveLength(2)
    // An hour later the far event is due; the others are not written again.
    expect(await write(parent, TZ, new Date(now.getTime() + HOUR))).toBe(1)
    expect(inbox(P).map((row) => row.title)).toContain('Coming up: Too far')
  })

  it('a deleted or muted reminder never comes back', async () => {
    event('remind-d1-gone', 2 * HOUR)
    expect(await write(parent, TZ)).toBe(1)
    d1.run('DELETE FROM "Notification" WHERE user_id = ?', P)
    expect(await write(parent, TZ)).toBe(0)
    expect(inbox(P)).toHaveLength(0)
    d1.run('UPDATE "User" SET notify_events = 0 WHERE id = ?', T)
    expect(await write(teen, TZ)).toBe(0)
    expect(d1.count('EventReminder', 'user_id = ?', T)).toBe(1)
    d1.run('UPDATE "User" SET notify_events = 1 WHERE id = ?', T)
    expect(await write(teen, TZ)).toBe(0)
    expect(inbox(T)).toHaveLength(0)
    // Deleting the event removes its proof with it.
    d1.run('DELETE FROM "Event" WHERE id = ?', 'remind-d1-gone')
    expect(d1.count('EventReminder', 'family_id = ?', A)).toBe(0)
  })

  it('follows who the event is for; a parent stands in for a person without an account', async () => {
    event('remind-d1-teen-only', 2 * HOUR, 'Band')
    event('remind-d1-kid-only', 3 * HOUR, 'Checkup')
    d1.insert('EventParticipant', [
      { id: 'remind-d1-p1', event_id: 'remind-d1-teen-only', family_id: A, user_id: T },
      { id: 'remind-d1-p2', event_id: 'remind-d1-kid-only', family_id: A, member_id: KID },
    ])
    expect(await write(parent, TZ)).toBe(1)
    expect(await write(teen, TZ)).toBe(1)
    expect(inbox(P).map((row) => row.title)).toEqual(['Coming up: Checkup'])
    expect(inbox(T).map((row) => row.title)).toEqual(['Coming up: Band'])
    // With people off, every event is the whole family's.
    process.env[EVENT_PEOPLE_READY_ENV] = '0'
    expect(await write(parent, TZ)).toBe(1)
    expect(inbox(P).map((row) => row.title).sort()).toEqual(['Coming up: Band', 'Coming up: Checkup'])
  })

  it('never crosses households, and the database refuses a foreign account', async () => {
    event('remind-d1-private', 2 * HOUR, 'PRIVATE A EVENT')
    expect(await write(foreign, TZ)).toBe(0)
    expect(inbox(F)).toHaveLength(0)
    event('remind-d1-b', 2 * HOUR, 'B event', B, F)
    expect(await write(foreign, TZ)).toBe(1)
    expect(await write(parent, TZ)).toBe(1)
    expect(inbox(P).map((row) => row.title)).toEqual(['Coming up: PRIVATE A EVENT'])
    expect(inbox(F).map((row) => row.title)).toEqual(['Coming up: B event'])
    expect(refused(`INSERT INTO "EventReminder" (id, event_id, family_id, user_id) VALUES ('remind-d1-x', 'remind-d1-private', '${A}', '${F}')`)).toBe(true)
    expect(refused(`UPDATE "EventReminder" SET user_id = '${T}' WHERE user_id = '${P}'`)).toBe(true)
  })

  it("uses each account's own lead time; the default is a day; the database refuses an unknown value", async () => {
    event('remind-d1-in-1h', HOUR, 'Soon')
    event('remind-d1-in-5h', 5 * HOUR, 'Later today')
    event('remind-d1-in-3d', 72 * HOUR, 'In three days')
    expect(await readD1ReminderLeadHours(parent, d1.db)).toBe(24)
    expect(await writeD1ReminderLeadHours({ userId: P, generation: 9 }, 2, now, d1.db)).toBe(false)
    expect(await writeD1ReminderLeadHours(parent, 2, now, d1.db)).toBe(true)
    expect(await writeD1ReminderLeadHours(teen, 168, now, d1.db)).toBe(true)
    expect(await readD1ReminderLeadHours(parent, d1.db)).toBe(2)
    expect(await write(parent, TZ)).toBe(1)
    expect(await write(teen, TZ)).toBe(3)
    expect(inbox(P).map((row) => row.title)).toEqual(['Coming up: Soon'])
    // Further out than tomorrow, the date is spelled out.
    expect(inbox(T).find((row) => row.title === 'Coming up: In three days')!.message).toBe('Sat, Jun 13 at 12:00 PM')
    // Widening the lead later picks up what is now inside it, once.
    expect(await writeD1ReminderLeadHours(parent, 12, now, d1.db)).toBe(true)
    expect(await write(parent, TZ)).toBe(1)
    expect(await write(parent, TZ)).toBe(0)
    expect(refused(`UPDATE "EventReminderPreference" SET hours = 5 WHERE user_id = '${P}'`)).toBe(true)
  })

  it('writes at most ten per read and the rest on the next', async () => {
    for (let i = 0; i < 12; i++) event(`remind-d1-many-${String(i).padStart(2, '0')}`, (i + 1) * HOUR, `Event ${i}`)
    expect(await write(parent, TZ)).toBe(10)
    expect(await write(parent, TZ)).toBe(2)
    expect(inbox(P)).toHaveLength(12)
  })
})
