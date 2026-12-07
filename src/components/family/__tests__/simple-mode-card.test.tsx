/**
 * @jest-environment jsdom
 */
// Simple mode card in Household settings: status from the household's own
// switches, a preview of what will be hidden, one PATCH, and Undo.
import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SimpleModeCard from '../SimpleModeCard'
import { defaultFeatures } from '@/lib/features'

const updateFeatures = jest.fn(async (..._args: unknown[]) => undefined)
const mockFeatures = jest.fn()
const mockCanManage = jest.fn(() => true)
jest.mock('@/components/providers/features-provider', () => ({
  useFeatures: () => ({
    features: mockFeatures(),
    updateFeatures,
    canManage: mockCanManage(),
  }),
}))

describe('SimpleModeCard', () => {
  beforeEach(() => {
    updateFeatures.mockReset()
    updateFeatures.mockImplementation(async () => undefined)
    mockCanManage.mockReturnValue(true)
  })

  it('shows simple mode on for a new household with the way to show more', () => {
    mockFeatures.mockReturnValue(defaultFeatures())
    render(<SimpleModeCard />)
    expect(screen.getByTestId('simple-mode-state').textContent).toBe('On')
    expect(screen.getByText(/Today, Calendar, Chores, Lists and Meals/)).toBeTruthy()
    expect(screen.getByText(/To turn a section on, open Features/)).toBeTruthy()
    expect(
      screen.getByRole('link', { name: /Show more features/ }).getAttribute('href'),
    ).toBe('/dashboard/features')
    expect(screen.queryByRole('button', { name: 'Switch to simple mode' })).toBeNull()
  })

  it('changes nothing until a parent confirms, then sends only the extras off and can undo', async () => {
    const user = userEvent.setup()
    mockFeatures.mockReturnValue({ ...defaultFeatures(), budget: true, notes: true })
    render(<SimpleModeCard />)
    expect(screen.getByTestId('simple-mode-state').textContent).toBe('Off')
    expect(screen.getByText(/Your family also sees: Pinned notes, Budget\./)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Switch to simple mode' }))
    expect(updateFeatures).not.toHaveBeenCalled()
    const region = screen.getByRole('region', { name: 'Switch to simple mode?' })
    expect(region.textContent).toContain('Pinned notes')
    expect(region.textContent).toContain('Budget')
    expect(region.textContent).toContain('Nothing is deleted')

    await user.click(screen.getByRole('button', { name: 'Use simple mode' }))
    expect(updateFeatures).toHaveBeenCalledWith({ budget: false, notes: false })
    await waitFor(() => expect(screen.getByText('Simple mode is on.')).toBeTruthy())

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(updateFeatures).toHaveBeenLastCalledWith({ budget: true, notes: true })
    await waitFor(() =>
      expect(screen.getByText('Your sections are back how they were.')).toBeTruthy(),
    )
  })

  it('confirms a plan that only turns sections back on (Meals off, nothing extra)', async () => {
    const user = userEvent.setup()
    mockFeatures.mockReturnValue({ ...defaultFeatures(), meals: false })
    render(<SimpleModeCard />)
    expect(screen.getByTestId('simple-mode-state').textContent).toBe('Off')
    expect(screen.getByText('Simple mode also needs: Meal planning.')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Switch to simple mode' }))
    const region = screen.getByRole('region', { name: 'Switch to simple mode?' })
    expect(region.textContent).toContain('These will be turned on:')
    expect(region.textContent).toContain('Meal planning')
    expect(region.textContent).not.toContain('These will be hidden:')
    expect(updateFeatures).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Use simple mode' }))
    expect(updateFeatures).toHaveBeenCalledWith({ meals: true })
    await waitFor(() => expect(screen.getByText('Simple mode is on.')).toBeTruthy())
  })

  it('reports a failed switch without claiming success', async () => {
    const user = userEvent.setup()
    mockFeatures.mockReturnValue({ ...defaultFeatures(), budget: true })
    updateFeatures.mockRejectedValueOnce(new Error('offline'))
    render(<SimpleModeCard />)
    await user.click(screen.getByRole('button', { name: 'Switch to simple mode' }))
    await user.click(screen.getByRole('button', { name: 'Use simple mode' }))
    await waitFor(() =>
      expect(screen.getByText(/Could not switch to simple mode/)).toBeTruthy(),
    )
    expect(screen.queryByText('Simple mode is on.')).toBeNull()
  })

  it('renders nothing for someone who cannot manage features', () => {
    mockFeatures.mockReturnValue(defaultFeatures())
    mockCanManage.mockReturnValue(false)
    const { container } = render(<SimpleModeCard />)
    expect(container.innerHTML).toBe('')
  })
})
