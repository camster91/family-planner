// One rule for "today" lists and counts (owner decision 2026-11-19): due today,
// or still open and overdue. Done chores from earlier days never come back.
import {
  belongsToToday,
  daysThatAreTodaySomewhere,
  isDueTodaySomewhere,
  isOpenChoreStatus,
  isOverdueChore,
  OPEN_CHORE_STATUSES,
} from '../chore-today'

const TODAY = '2026-11-19'

describe('chore-today', () => {
  it('treats pending, in progress and overdue as open', () => {
    expect(OPEN_CHORE_STATUSES).toEqual(['pending', 'in_progress', 'overdue'])
    for (const status of ['pending', 'in_progress', 'overdue']) expect(isOpenChoreStatus(status)).toBe(true)
    for (const status of ['completed', 'verified', 'approved', '']) expect(isOpenChoreStatus(status)).toBe(false)
  })

  it('marks an open chore from an earlier day overdue ("Mow the lawn", 3 days ago)', () => {
    expect(isOverdueChore('2026-11-16', 'overdue', TODAY)).toBe(true)
    expect(isOverdueChore('2026-11-18', 'pending', TODAY)).toBe(true)
    expect(isOverdueChore('2026-11-19', 'pending', TODAY)).toBe(false)
    expect(isOverdueChore('2026-11-16', 'completed', TODAY)).toBe(false)
  })

  it("keeps today's chores whatever their status, adds overdue open ones, and nothing later", () => {
    expect(belongsToToday('2026-11-19', 'verified', TODAY)).toBe(true)
    expect(belongsToToday('2026-11-19', 'pending', TODAY)).toBe(true)
    expect(belongsToToday('2026-11-16', 'overdue', TODAY)).toBe(true)
    expect(belongsToToday('2026-11-16', 'verified', TODAY)).toBe(false)
    expect(belongsToToday('2026-11-20', 'pending', TODAY)).toBe(false)
  })
})

describe('isDueTodaySomewhere (what the shared tablet may tick, O-4)', () => {
  // 15:00 UTC: from UTC-12 to UTC+14 it is the 19th or the 20th somewhere.
  const NOW = new Date('2026-11-19T15:00:00Z')

  it('accepts the days that are today in some zone, as a day key or a stored date', () => {
    expect([...daysThatAreTodaySomewhere(NOW)].sort()).toEqual(['2026-11-19', '2026-11-20'])
    expect(isDueTodaySomewhere('2026-11-19', NOW)).toBe(true)
    expect(isDueTodaySomewhere(new Date('2026-11-20T00:00:00Z'), NOW)).toBe(true)
  })

  it('refuses an overdue day the board still lists, and a future day', () => {
    // The board shows this as "Overdue" (belongsToToday), but the tablet may not tick it.
    expect(belongsToToday('2026-11-16', 'pending', TODAY)).toBe(true)
    expect(isDueTodaySomewhere('2026-11-16', NOW)).toBe(false)
    expect(isDueTodaySomewhere('2026-11-22', NOW)).toBe(false)
  })
})
