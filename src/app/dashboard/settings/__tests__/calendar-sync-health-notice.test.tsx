/**
 * @jest-environment jsdom
 */
// Settings → Connected calendars shows a "not syncing" notice above the list
// for connections the server marks as needing attention, opens the section,
// and offers Reconnect only to the member who connected the calendar.
import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CalendarSyncSection from '../CalendarSyncSection'

const BASE = {
  provider: 'google',
  provider_label: 'Google Calendar',
  calendar_id: 'primary',
  calendar_name: 'Home',
  push_mode: 'linked',
  status: 'ok',
  last_synced_at: new Date().toISOString(),
  last_error: null,
  conflicts_count: 0,
  owner: { id: 'u1', name: 'Pat' },
  is_mine: true,
  health: 'ok',
}

function mockApi(connections: unknown[]) {
  const urls: string[] = []
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    urls.push(`${(init?.method ?? 'GET').toUpperCase()} ${url}`)
    const body = url === '/api/calendar/connections'
      ? { providers: [{ id: 'google', label: 'Google Calendar' }], connections }
      : { error: 'nope' }
    return { ok: url === '/api/calendar/connections', status: url === '/api/calendar/connections' ? 200 : 500, json: async () => body } as Response
  }) as unknown as typeof fetch
  return urls
}

afterEach(() => jest.restoreAllMocks())

it('shows no notice while every calendar is healthy', async () => {
  mockApi([{ ...BASE, id: 'c1' }])
  render(<CalendarSyncSection />)
  await screen.findByText(/Google Calendar · Home/)
  expect(screen.queryByTestId('calendar-sync-health')).toBeNull()
})

it('summarises calendars that stopped syncing and reconnects the viewer’s own', async () => {
  const urls = mockApi([
    { ...BASE, id: 'c1', status: 'reauth_required', health: 'needs_reconnect' },
    { ...BASE, id: 'c2', provider: 'microsoft', provider_label: 'Outlook', is_mine: false, owner: { id: 'u2', name: 'Sam' }, status: 'reauth_required', health: 'needs_reconnect' },
    { ...BASE, id: 'c3', provider: 'icloud', provider_label: 'iCloud Calendar', status: 'error', health: 'failing' },
  ])
  render(<CalendarSyncSection />)
  const notice = await screen.findByTestId('calendar-sync-health')
  expect(notice.textContent).toContain('3 connected calendars are not syncing')
  expect(notice.textContent).toContain('Google Calendar lost access')
  expect(notice.textContent).toContain('Sam needs to reconnect Outlook.')
  expect(notice.textContent).toContain('iCloud Calendar keeps failing to sync')
  // Reconnect only for the viewer's own revoked calendar.
  expect(screen.queryByRole('button', { name: 'Reconnect Outlook' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Reconnect iCloud Calendar' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Reconnect Google Calendar' }))
  await waitFor(() => expect(urls).toContain('POST /api/calendar/connections/google/start'))
  // The section is opened so the notice is visible.
  expect((document.getElementById('calendar-sync') as HTMLDetailsElement | null)?.open).toBe(true)
})
