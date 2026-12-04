/**
 * @jest-environment jsdom
 */
// Fridge "by person" layout: the board setting switches the fridge from the
// card grid to one column per person, using the same chore tick action.
import * as React from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { I18nProvider } from '@/i18n'
import { ToastProvider } from '@/components/ui/toast'
import TodayBoard from '../TodayBoard'
import type { TodayBoardData } from '@/app/dashboard/today/today-board-data'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))

const NOW = new Date(2026, 0, 5, 12, 0, 0)
const iso = (h: number) => new Date(2026, 0, 5, h, 0, 0).toISOString()

function data(view: 'cards' | 'people' | undefined): TodayBoardData {
  return {
    generatedAt: NOW.toISOString(),
    members: [
      { id: 'p', name: 'Avery Parent', color: 'purple' },
      { id: 'c', name: 'Casey Child', color: 'indigo' },
    ],
    events: [
      {
        id: 'e1',
        title: 'Dentist',
        start: iso(9),
        end: iso(10),
        isTask: false,
        source: null,
        addedById: 'p',
        forPeople: [{ name: 'Casey Child', color: 'indigo' }],
      },
      { id: 'e2', title: 'School concert', start: iso(15), end: iso(16), isTask: false, source: { name: 'School', color: null }, addedById: null },
    ],
    chores: [
      { id: 'k1', title: 'Tidy room', dueDay: '2026-01-05', status: 'pending', assigneeId: 'c' },
      { id: 'k2', title: 'Dishes', dueDay: '2026-01-05', status: 'verified', assigneeId: 'p' },
    ],
    dinners: [],
    shopping: { items: [], total: 0 },
    links: { calendar: null, chores: null, meals: null, lists: null, features: null },
    weather: null,
    ...(view ? { display: { idleMinutes: 0, night: null, view } } : {}),
  }
}

async function renderBoard(board: TodayBoardData, props: Partial<React.ComponentProps<typeof TodayBoard>> = {}) {
  jest.useFakeTimers({ now: NOW })
  const utils = render(
    <ToastProvider><I18nProvider locale="en">
      <TodayBoard data={board} fridgeMode {...props} />
    </I18nProvider></ToastProvider>,
  )
  await act(async () => {
    jest.advanceTimersByTime(0)
  })
  return utils
}

afterEach(() => {
  jest.useRealTimers()
})

describe('fridge by-person layout', () => {
  it('keeps the card grid by default and for older snapshots without a view', async () => {
    await renderBoard(data(undefined))
    expect(screen.queryByTestId('region-people')).toBeNull()
    expect(screen.getByTestId('region-chores')).toBeTruthy()
  })

  it('keeps the card grid outside fridge mode even when the household chose people', async () => {
    await renderBoard(data('people'), { fridgeMode: false })
    expect(screen.queryByTestId('region-people')).toBeNull()
  })

  it('shows a column per person, a shared column for events for nobody, and the rail', async () => {
    await renderBoard(data('people'))
    const people = screen.getByTestId('region-people')
    expect(screen.getByTestId('board-grid').getAttribute('data-board-view')).toBe('people')
    expect(within(people).getByRole('heading', { name: 'Avery' })).toBeTruthy()
    expect(within(people).getByRole('heading', { name: 'Casey' })).toBeTruthy()
    expect(within(people).getByRole('heading', { name: 'Everyone' })).toBeTruthy()
    // Dentist is for Casey, never for Avery who added it.
    expect(within(screen.getByRole('list', { name: "Casey's day" })).getByText('Dentist')).toBeTruthy()
    expect(within(screen.getByRole('list', { name: "Avery's day" })).queryByText('Dentist')).toBeNull()
    expect(within(screen.getByRole('list', { name: "Everyone's day" })).getByText('School concert')).toBeTruthy()
    expect(screen.getByTestId('people-now')).toBeTruthy()
    expect(screen.getByTestId('region-dinner')).toBeTruthy()
    expect(screen.getByTestId('region-groceries')).toBeTruthy()
  })

  it('lists each person’s open chores under their column, with a calm line when done', async () => {
    await renderBoard(data('people'))
    const columns = screen.getAllByTestId('people-chores')
    expect(within(columns[0]).getByText('All done for today')).toBeTruthy()
    expect(within(columns[1]).getByText('Tidy room')).toBeTruthy()
  })

  it('ticks a chore through the same board action as the card grid', async () => {
    const completeChore = jest.fn().mockResolvedValue({ ok: true })
    await renderBoard(data('people'), {
      tileActions: {
        canCompleteChore: () => true,
        canTickGroceries: false,
        completeChore,
        setGroceryChecked: jest.fn(),
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Tidy room/ }))
    })
    expect(completeChore).toHaveBeenCalledWith(expect.objectContaining({ id: 'k1' }))
  })
})
