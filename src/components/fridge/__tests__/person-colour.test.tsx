/**
 * @jest-environment jsdom
 */
// Readable from across the kitchen: on the card layout too, each event row
// carries the colour of who it is for, and each chore's tick circle the
// colour of whose chore it is. Colour is decoration next to visible names.
import * as React from 'react'
import { render, screen, within } from '@testing-library/react'
import { I18nProvider } from '@/i18n'
import { ChoresRegion, PersonStripe, ScheduleEventRows } from '../regions'
import type { PersonChores, TodayEvent } from '../board-model'

const at = (h: number) => new Date(2026, 0, 5, h, 0, 0).toISOString()

function event(id: string, forPeople?: TodayEvent['forPeople']): TodayEvent {
  return {
    id,
    title: id,
    start: at(9),
    end: at(10),
    isTask: false,
    source: null,
    happeningNow: false,
    startedEarlier: false,
    ...(forPeople ? { forPeople } : {}),
  }
}

function wrap(node: React.ReactNode) {
  return render(<I18nProvider locale="en">{node}</I18nProvider>)
}

describe('PersonStripe', () => {
  it('draws one band per person, in their colours, and nothing for nobody', () => {
    const { container, rerender } = render(
      <PersonStripe people={[{ color: 'indigo' }, { color: 'orange' }]} />,
    )
    const bands = container.querySelectorAll('[data-testid="person-stripe"] > span')
    // jsdom cannot hold var() colours, so the palette key is what is checked.
    expect([...bands].map((b) => b.getAttribute('data-member-color'))).toEqual(['indigo', 'orange'])
    expect(container.querySelector('[data-testid="person-stripe"]')?.getAttribute('aria-hidden')).toBe('true')
    rerender(<PersonStripe people={[]} />)
    expect(container.querySelector('[data-testid="person-stripe"]')).toBeNull()
  })

  it('caps the bands at four', () => {
    const { container } = render(
      <PersonStripe people={['indigo', 'sky', 'green', 'orange', 'purple'].map((color) => ({ color: color as 'indigo' }))} />,
    )
    expect(container.querySelectorAll('[data-testid="person-stripe"] > span')).toHaveLength(4)
  })
})

describe('event rows', () => {
  it('stripe an event for someone and leave an event for nobody plain', () => {
    wrap(
      <ScheduleEventRows
        events={[event('Dentist', [{ name: 'Casey Child', color: 'indigo' }]), event('Concert')]}
      />,
    )
    const [dentist, concert] = screen.getAllByTestId('today-event')
    expect(within(dentist).getByTestId('person-stripe')).toBeTruthy()
    // The chip still names the person; the stripe is only decoration.
    expect(within(dentist).getByText('For Casey')).toBeTruthy()
    expect(within(concert).queryByTestId('person-stripe')).toBeNull()
  })
})

describe('chore rows', () => {
  it("colour each tick circle with its person's colour", () => {
    const people: PersonChores[] = [
      {
        member: { id: 'c', name: 'Casey Child', color: 'orange' },
        open: [{ id: 'k1', title: 'Tidy room', dueDay: '2026-01-05', status: 'pending', assigneeId: 'c' }],
        doneCount: 0,
        awaitingCheckCount: 0,
      },
    ]
    wrap(<ChoresRegion people={people} choresHref={null} onTick={jest.fn()} canTick={() => true} />)
    const circle = screen.getByTestId('board-chore').querySelector('svg[data-member-color]') as SVGElement
    expect(circle.getAttribute('data-member-color')).toBe('orange')
  })
})
