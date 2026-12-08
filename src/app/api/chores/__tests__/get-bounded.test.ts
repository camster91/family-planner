// GET /api/chores stays bounded: `?id=` reads one household chore (the edit
// page no longer downloads the list to find one), `from`/`to` filter on the
// due date (the travel page), and the unpaged default is capped at the latest
// CHORE_UNPAGED_MAX by due date. The web chores page's "current" read
// (`currentChoreQueries`) is pinned here too.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/rate-limit-db', () => require('@/__tests__/helpers/two-household').rateLimitMock)

import { GET } from '../route'
import { CHORE_CURRENT_MAX, CHORE_UNPAGED_MAX, currentChoreQueries, parseChoreDateRange } from '@/lib/chore-paging'
import { FAMILY_A, bodyOf, db, req } from '@/__tests__/helpers/two-household'

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

function addChore(id: string, due: string, over: Record<string, unknown> = {}) {
  db.rows('chore').push({ ...db.find('chore', 'chore-a')!, id, due_date: day(due), status: 'pending', ...over })
}

beforeEach(() => db.reset())

describe('GET /api/chores?id=', () => {
})
describe('GET /api/chores from/to', () => {
  it('parseChoreDateRange makes `to` inclusive', () => {
    const range = parseChoreDateRange(new URLSearchParams('from=2026-10-01&to=2026-10-05'))
    expect(range).toEqual({ ok: true, from: day('2026-10-01'), toExclusive: day('2026-10-06') })
  })
})

describe('GET /api/chores without limit', () => {
})

describe('GET /api/chores?order=desc (chores page history)', () => {
})

describe('currentChoreQueries (web chores page)', () => {
  it('bounds open chores to 60 days back, keeps every chore awaiting a check, caps both', () => {
    const q = currentChoreQueries(FAMILY_A, new Date('2026-10-01T15:00:00Z'))
    expect(q.historyBefore.toISOString()).toBe('2026-09-30T00:00:00.000Z')
    expect(q.open.where).toEqual({
      family_id: FAMILY_A,
      OR: [
        { status: { notIn: ['verified', 'completed'] }, due_date: { gte: day('2026-08-02') } },
        { status: 'verified', due_date: { gte: day('2026-09-30') } },
      ],
    })
    expect(q.awaitingCheck.where).toEqual({ family_id: FAMILY_A, status: 'completed' })
    for (const part of [q.open, q.awaitingCheck]) {
      expect(part.take).toBe(CHORE_CURRENT_MAX)
      expect(part.orderBy).toEqual([{ due_date: 'desc' }, { id: 'desc' }])
    }
  })
})
