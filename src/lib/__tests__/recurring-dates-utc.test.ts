/**
 * Recurring chore date math is UTC-only (due dates are stored at UTC
 * midnight). Previously `nextDueDate` and the expander used local
 * `setHours`/`setDate`/`setMonth`, so on a server whose zone is not UTC a
 * UTC-midnight due date moved to the previous local day and every generated
 * date landed on local midnight (04:00 or 05:00 UTC in Toronto).
 *
 * Jest ignores `process.env.TZ` set inside a test file, so the last test runs
 * this file and the main recurring-chores suite again in a child Jest with
 * TZ=America/Toronto.
 */
import { spawnSync } from 'child_process'
import path from 'path'

jest.mock('@/lib/beta-metrics', () => ({ recordBetaMetric: async () => undefined }))

import { nextDueDate, startOfDay } from '@/lib/recurringChores'

const utc = (y: number, m: number, d: number, h = 0) => new Date(Date.UTC(y, m - 1, d, h))
const isUtcMidnight = (d: Date) =>
  d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0

describe('nextDueDate (UTC)', () => {
  it.each([
    ['daily', utc(2026, 9, 1), utc(2026, 9, 2)],
    ['weekly', utc(2026, 9, 1), utc(2026, 9, 8)],
    ['monthly', utc(2026, 9, 1), utc(2026, 10, 1)],
    // Across the Toronto DST changes (Mar 8 and Nov 1 2026).
    ['daily', utc(2026, 3, 7), utc(2026, 3, 8)],
    ['weekly', utc(2026, 3, 5), utc(2026, 3, 12)],
    ['weekly', utc(2026, 10, 29), utc(2026, 11, 5)],
    ['monthly', utc(2026, 10, 15), utc(2026, 11, 15)],
    // A time later in the UTC day still gives the next UTC calendar day.
    ['daily', utc(2026, 9, 1, 23), utc(2026, 9, 2)],
    ['daily', utc(2026, 9, 1, 1), utc(2026, 9, 2)],
    // Year end and short months never skip February.
    ['daily', utc(2026, 12, 31), utc(2027, 1, 1)],
    ['monthly', utc(2026, 1, 29), utc(2026, 2, 28)],
    ['monthly', utc(2026, 1, 30), utc(2026, 2, 28)],
    ['monthly', utc(2026, 1, 31), utc(2026, 2, 28)],
    ['monthly', utc(2028, 1, 29), utc(2028, 2, 29)],
    ['monthly', utc(2028, 1, 30), utc(2028, 2, 29)],
    ['monthly', utc(2028, 1, 31), utc(2028, 2, 29)],
    ['monthly', utc(2026, 12, 31), utc(2027, 1, 31)],
  ])('%s after %s is %s at UTC midnight', (frequency, from, expected) => {
    const next = nextDueDate(from as Date, frequency as string)!
    expect(next.toISOString()).toBe((expected as Date).toISOString())
    expect(isUtcMidnight(next)).toBe(true)
  })

  it.each([29, 30, 31])('restores day %s after February and clamps April independently', (anchor) => {
    const feb = nextDueDate(utc(2026, 1, anchor), 'monthly', [], anchor)!
    const mar = nextDueDate(feb, 'monthly', [], anchor)!
    const apr = nextDueDate(mar, 'monthly', [], anchor)!
    const may = nextDueDate(apr, 'monthly', [], anchor)!
    expect([feb, mar, apr, may].map(d => d.toISOString().slice(0, 10))).toEqual([
      '2026-02-28', `2026-03-${anchor}`, `2026-04-${Math.min(anchor, 30)}`, `2026-05-${anchor}`,
    ])
  })

  it('once and unknown frequencies have no next date', () => {
    expect(nextDueDate(utc(2026, 9, 1), 'once')).toBeNull()
    expect(nextDueDate(utc(2026, 9, 1), 'yearly')).toBeNull()
  })

  it('startOfDay is midnight UTC of the same UTC day', () => {
    expect(startOfDay(utc(2026, 9, 1, 23)).toISOString()).toBe('2026-09-01T00:00:00.000Z')
    expect(startOfDay(utc(2026, 9, 1, 1)).toISOString()).toBe('2026-09-01T00:00:00.000Z')
  })
})

const IN_CHILD = process.env.FP_RECURRING_TZ_CHILD === '1'

describe('under a non-UTC server zone', () => {
  if (IN_CHILD) {
    it('the child really runs in a zone with a UTC offset', () => {
      expect(new Date(Date.UTC(2026, 8, 1)).getTimezoneOffset()).not.toBe(0)
    })
    return
  }
})
