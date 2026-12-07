/**
 * Pure view model for the fridge "by person" layout: one column per household
 * member with today's timed events placed on an hour timeline.
 *
 * Who an event belongs to comes only from `forPeople` (people on events). The
 * person who added an event is not who attends it, so `addedById` is never
 * used here. An event with no people, or whose people are not shown as a
 * column, goes to the shared "Everyone" column so nothing is dropped.
 *
 * A person is matched by the board member id `forPeople` carries. Snapshots
 * from servers before that id only have a name and a board colour, so those
 * match on both; two members with the same name and colour cannot be told
 * apart that way, and their events go to "Everyone" rather than to a guess.
 */
import type { BoardEvent, BoardMember } from '@/app/dashboard/today/today-board-data'
import { allDayCovers } from '@/lib/all-day'

/** Person columns that fit the 1280px fridge; others are named in a note. */
export const MAX_PEOPLE_COLUMNS = 5
/** Hours shown when today's events all fit inside them. */
export const DEFAULT_TIMELINE_START = 7
export const DEFAULT_TIMELINE_END = 21
/**
 * A portrait tablet has less height for the timeline once dinner and
 * groceries sit under it, so it starts from a shorter day. Events outside it
 * still widen the timeline.
 */
export const PORTRAIT_TIMELINE_HOURS = { start: 8, end: 20 } as const

export interface PlacedEvent {
  event: BoardEvent
  /** Position inside the timeline, in percent of its height. */
  top: number
  height: number
  /** Side-by-side lane for overlapping events, and how many lanes share the slot. */
  lane: number
  lanes: number
}

export interface PeopleColumn {
  /** null for the shared "Everyone" column. */
  member: BoardMember | null
  events: PlacedEvent[]
}

export interface PeopleDay {
  allDay: BoardEvent[]
  columns: PeopleColumn[]
  /** Members left out of the columns (beyond MAX_PEOPLE_COLUMNS). */
  hiddenMembers: number
  /** Whole hours the timeline spans, start inclusive, end exclusive. */
  startHour: number
  endHour: number
  /** The current time as a percent of the timeline, or null outside it. */
  nowAt: number | null
}

function localMidnight(now: Date): Date {
  const d = new Date(now.getTime())
  d.setHours(0, 0, 0, 0)
  return d
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d.getTime())
  next.setDate(next.getDate() + days)
  return next
}

/** Hours since local midnight of `day`, clipped to the day. */
function hourOf(instant: number, dayStart: Date, dayEnd: Date): number {
  const clipped = Math.min(Math.max(instant, dayStart.getTime()), dayEnd.getTime())
  // Wall-clock hours, so a DST day still reads 0 to 24 on the board.
  const d = new Date(clipped)
  if (clipped >= dayEnd.getTime()) return 24
  return d.getHours() + d.getMinutes() / 60
}

function personKey(name: string, color: string | undefined): string {
  return `${name}\u0000${color ?? ''}`
}

/**
 * Today's events by person, placed on a timeline that covers the default
 * hours and grows to fit any event outside them.
 */
export function peopleDay(
  events: BoardEvent[],
  members: BoardMember[],
  now: Date,
  dayKey: string,
  maxColumns: number = MAX_PEOPLE_COLUMNS,
  defaultHours: { start: number; end: number } = { start: DEFAULT_TIMELINE_START, end: DEFAULT_TIMELINE_END },
  /**
   * The hours a block takes on screen at its minimum height. Blocks are never
   * shorter than that, so two events closer than it would paint over each
   * other in one lane; they get side-by-side lanes instead. 0 places by time only.
   */
  minBlockHours = 0,
): PeopleDay {
  const dayStart = localMidnight(now)
  const dayEnd = addDays(dayStart, 1)

  const allDay = events
    .filter((e) => e.allDay && allDayCovers(e, dayKey))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  const timed = events
    .filter((e) => !e.allDay)
    .filter((e) => new Date(e.start).getTime() < dayEnd.getTime() && new Date(e.end).getTime() > dayStart.getTime())
    .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))

  const shown = members.slice(0, Math.max(0, maxColumns))
  // A key that two shown members share is ambiguous and matches nobody.
  const byKey = new Map<string, BoardMember | null>()
  for (const m of shown) {
    const key = personKey(m.name, m.color)
    byKey.set(key, byKey.has(key) ? null : m)
  }

  const perMember = new Map<string, BoardEvent[]>(shown.map((m) => [m.id, []]))
  const everyone: BoardEvent[] = []
  for (const e of timed) {
    const ids = new Set<string>()
    for (const person of e.forPeople ?? []) {
      if (person.id !== undefined) {
        // An id that is not a shown column (a member past the cap) matches nobody.
        if (perMember.has(person.id)) ids.add(person.id)
        continue
      }
      const member = byKey.get(personKey(person.name, person.color))
      if (member) ids.add(member.id)
    }
    if (ids.size === 0) everyone.push(e)
    for (const id of ids) perMember.get(id)!.push(e)
  }

  let startHour = defaultHours.start
  let endHour = defaultHours.end
  for (const e of timed) {
    startHour = Math.min(startHour, Math.floor(hourOf(new Date(e.start).getTime(), dayStart, dayEnd)))
    endHour = Math.max(endHour, Math.ceil(hourOf(new Date(e.end).getTime(), dayStart, dayEnd)))
  }
  const span = endHour - startHour
  const toPercent = (hour: number) => ((hour - startHour) / span) * 100

  const place = (list: BoardEvent[]): PlacedEvent[] => {
    const placed: PlacedEvent[] = []
    // Overlapping events form a cluster and share its width in lanes.
    let cluster: PlacedEvent[] = []
    let clusterEnd = -Infinity
    let laneEnds: number[] = []
    const close = () => {
      for (const p of cluster) p.lanes = laneEnds.length
      cluster = []
      laneEnds = []
    }
    for (const e of list) {
      const from = hourOf(new Date(e.start).getTime(), dayStart, dayEnd)
      const to = Math.max(hourOf(new Date(e.end).getTime(), dayStart, dayEnd), from)
      // Where the block ends on screen, which is later than `to` for a short event.
      const shownTo = Math.max(to, from + minBlockHours)
      if (from >= clusterEnd) {
        close()
        clusterEnd = shownTo
      } else {
        clusterEnd = Math.max(clusterEnd, shownTo)
      }
      let lane = laneEnds.findIndex((end) => end <= from)
      if (lane === -1) {
        lane = laneEnds.length
        laneEnds.push(shownTo)
      } else {
        laneEnds[lane] = shownTo
      }
      const p: PlacedEvent = { event: e, top: toPercent(from), height: toPercent(to) - toPercent(from), lane, lanes: 1 }
      cluster.push(p)
      placed.push(p)
    }
    close()
    return placed
  }

  const columns: PeopleColumn[] = shown.map((member) => ({ member, events: place(perMember.get(member.id)!) }))
  if (everyone.length > 0) columns.push({ member: null, events: place(everyone) })

  const nowHour = hourOf(now.getTime(), dayStart, dayEnd)
  return {
    allDay,
    columns,
    hiddenMembers: Math.max(0, members.length - shown.length),
    startHour,
    endHour,
    nowAt: nowHour >= startHour && nowHour <= endHour ? toPercent(nowHour) : null,
  }
}
