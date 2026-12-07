// Fridge "by person" view model: which column an event goes to, where it sits
// on the timeline, and how overlapping events share a column.
import { peopleDay, DEFAULT_TIMELINE_END, DEFAULT_TIMELINE_START } from '../people-day'
import type { BoardEvent, BoardMember } from '@/app/dashboard/today/today-board-data'

// Local noon on Monday 5 January 2026 in whatever zone the test runs in.
const NOW = new Date(2026, 0, 5, 12, 0, 0)
const DAY = '2026-01-05'
const at = (h: number, m = 0, day = 5) => new Date(2026, 0, day, h, m, 0).toISOString()

const MEMBERS: BoardMember[] = [
  { id: 'a', name: 'Avery Parent', color: 'purple' },
  { id: 'c', name: 'Casey Child', color: 'indigo' },
  { id: 't', name: 'Taylor Child', color: 'orange' },
]

function ev(id: string, from: number, to: number, extra: Partial<BoardEvent> = {}): BoardEvent {
  return { id, title: id, start: at(from), end: at(to), isTask: false, source: null, ...extra }
}

describe('peopleDay', () => {
  it('puts an event in the column of each person it is for, matched by name and colour', () => {
    const day = peopleDay(
      [ev('dentist', 9, 10, { forPeople: [{ name: 'Avery Parent', color: 'purple' }, { name: 'Casey Child', color: 'indigo' }] })],
      MEMBERS,
      NOW,
      DAY,
    )
    const ids = (memberId: string) =>
      day.columns.find((c) => c.member?.id === memberId)!.events.map((p) => p.event.id)
    expect(ids('a')).toEqual(['dentist'])
    expect(ids('c')).toEqual(['dentist'])
    expect(ids('t')).toEqual([])
    // Nothing left over, so no shared column.
    expect(day.columns.some((c) => c.member === null)).toBe(false)
  })

  it('never uses who added an event; events for nobody go to the shared column', () => {
    const day = peopleDay([ev('imported', 15, 16, { addedById: 'a' })], MEMBERS, NOW, DAY)
    expect(day.columns.find((c) => c.member?.id === 'a')!.events).toEqual([])
    const everyone = day.columns.find((c) => c.member === null)!
    expect(everyone.events.map((p) => p.event.id)).toEqual(['imported'])
  })

  it('sends an event to the shared column when two members share a name and colour', () => {
    const twins: BoardMember[] = [
      { id: 'x', name: 'Sam', color: 'green' },
      { id: 'y', name: 'Sam', color: 'green' },
    ]
    const day = peopleDay([ev('swim', 9, 10, { forPeople: [{ name: 'Sam', color: 'green' }] })], twins, NOW, DAY)
    expect(day.columns.filter((c) => c.member).every((c) => c.events.length === 0)).toBe(true)
    expect(day.columns.find((c) => c.member === null)!.events).toHaveLength(1)
  })

  it('matches on the member id when the server sends one, telling same-name twins apart', () => {
    const twins: BoardMember[] = [
      { id: 'x', name: 'Sam', color: 'green' },
      { id: 'y', name: 'Sam', color: 'green' },
    ]
    const day = peopleDay([ev('swim', 9, 10, { forPeople: [{ id: 'y', name: 'Sam', color: 'green' }] })], twins, NOW, DAY)
    expect(day.columns.find((c) => c.member?.id === 'x')!.events).toEqual([])
    expect(day.columns.find((c) => c.member?.id === 'y')!.events.map((p) => p.event.id)).toEqual(['swim'])
    expect(day.columns.some((c) => c.member === null)).toBe(false)
  })

  it('trusts the id over the name and colour, and sends an id past the column cap to the shared column', () => {
    const renamed = peopleDay(
      [ev('club', 15, 16, { forPeople: [{ id: 'c', name: 'Old name', color: 'sky' }] })],
      MEMBERS,
      NOW,
      DAY,
    )
    expect(renamed.columns.find((c) => c.member?.id === 'c')!.events).toHaveLength(1)
    const hidden = peopleDay([ev('late', 15, 16, { forPeople: [{ id: 't', name: 'Taylor Child', color: 'orange' }] })], MEMBERS, NOW, DAY, 2)
    expect(hidden.columns.find((c) => c.member === null)!.events.map((p) => p.event.id)).toEqual(['late'])
  })

  it('keeps all-day events out of the timeline and lists them separately', () => {
    const allDay = ev('holiday', 0, 23, { allDay: true, start: at(0), end: at(23, 59) })
    const day = peopleDay([allDay, ev('lunch', 12, 13)], MEMBERS, NOW, DAY)
    expect(day.allDay.map((e) => e.id)).toEqual(['holiday'])
    const placed = day.columns.flatMap((c) => c.events.map((p) => p.event.id))
    expect(placed).toEqual(['lunch'])
  })

  it('shows the default hours and grows to fit early and late events', () => {
    expect(peopleDay([ev('lunch', 12, 13)], MEMBERS, NOW, DAY)).toMatchObject({
      startHour: DEFAULT_TIMELINE_START,
      endHour: DEFAULT_TIMELINE_END,
    })
    const wide = peopleDay([ev('run', 5, 6), ev('flight', 22, 23)], MEMBERS, NOW, DAY)
    expect(wide.startHour).toBe(5)
    expect(wide.endHour).toBe(23)
  })

  it('starts from shorter hours on a portrait tablet and still fits outside events', () => {
    const portrait = { start: 8, end: 20 }
    expect(peopleDay([ev('lunch', 12, 13)], MEMBERS, NOW, DAY, 5, portrait)).toMatchObject({ startHour: 8, endHour: 20 })
    expect(peopleDay([ev('swim', 7, 8)], MEMBERS, NOW, DAY, 5, portrait).startHour).toBe(7)
  })

  it('places events and the current time as a share of the timeline', () => {
    // 7:00 to 21:00 is 14 hours; 9:00 to 10:00 is the 2nd to 3rd hour.
    const day = peopleDay([ev('school', 9, 10)], MEMBERS, NOW, DAY)
    const placed = day.columns.find((c) => c.member === null)!.events[0]
    expect(placed.top).toBeCloseTo((2 / 14) * 100)
    expect(placed.height).toBeCloseTo((1 / 14) * 100)
    expect(day.nowAt).toBeCloseTo((5 / 14) * 100)
  })

  it('gives overlapping events side-by-side lanes and lets a later event reuse a lane', () => {
    const day = peopleDay([ev('a1', 9, 11), ev('a2', 10, 12), ev('a3', 13, 14)], MEMBERS, NOW, DAY)
    const placed = day.columns.find((c) => c.member === null)!.events
    expect(placed.map((p) => [p.event.id, p.lane, p.lanes])).toEqual([
      ['a1', 0, 2],
      ['a2', 1, 2],
      ['a3', 0, 1],
    ])
  })

  it('gives back-to-back events their own lanes when blocks are drawn taller than the gap', () => {
    const half = (id: string, h: number, m: number) => ({ ...ev(id, 0, 0), start: at(h, m), end: at(h, m + 30) })
    const list = [half('school', 8, 15), half('pickup', 8, 45), ev('lunch', 12, 13)]
    // By time alone the half hours do not overlap: one lane each.
    const byTime = peopleDay(list, MEMBERS, NOW, DAY).columns.find((c) => c.member === null)!.events
    expect(byTime.map((p) => p.lanes)).toEqual([1, 1, 1])
    // Drawn at least an hour tall, the two would cover each other: two lanes.
    const drawn = peopleDay(list, MEMBERS, NOW, DAY, 5, undefined, 1).columns.find((c) => c.member === null)!.events
    expect(drawn.map((p) => [p.event.id, p.lane, p.lanes])).toEqual([
      ['school', 0, 2],
      ['pickup', 1, 2],
      ['lunch', 0, 1],
    ])
  })

  it('clips an event that started yesterday to the start of today', () => {
    const overnight = { ...ev('overnight', 0, 0), start: at(22, 0, 4), end: at(8) }
    const day = peopleDay([overnight], MEMBERS, NOW, DAY)
    expect(day.startHour).toBe(0)
    expect(day.columns.find((c) => c.member === null)!.events[0].top).toBe(0)
  })

  it('caps the person columns and counts the members left out', () => {
    const many: BoardMember[] = Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, name: `M${i}`, color: 'sky' }))
    const day = peopleDay([], many, NOW, DAY)
    expect(day.columns).toHaveLength(5)
    expect(day.hiddenMembers).toBe(2)
  })

  it('leaves out events on other days', () => {
    const day = peopleDay([{ ...ev('tomorrow', 9, 10), start: at(9, 0, 6), end: at(10, 0, 6) }], MEMBERS, NOW, DAY)
    expect(day.columns.flatMap((c) => c.events)).toEqual([])
  })
})
