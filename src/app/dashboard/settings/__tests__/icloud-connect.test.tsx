/**
 * @jest-environment jsdom
 */
// Settings → Connected calendars → Connect iCloud Calendar: a form (Apple ID +
// app-specific password), not an OAuth redirect; errors are explained; on
// success the calendar picker opens. API mocked.
import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CalendarSyncSection from '../CalendarSyncSection'
import { FAKE_APP_PASSWORD } from '@/lib/calendar-sync/__tests__/fake-caldav'

type Call = { url: string; method: string; body: any }

const ICLOUD = {
  id: 'conn-icloud',
  provider: 'icloud',
  provider_label: 'iCloud Calendar',
  calendar_id: null,
  calendar_name: null,
  push_mode: 'linked',
  status: 'pending',
  last_synced_at: null,
  last_error: null,
  conflicts_count: 0,
  owner: { id: 'u1', name: 'Pat' },
  is_mine: true,
}

function mockApi(connectAnswer: { status: number; body: unknown }) {
  const calls: Call[] = []
  let connected = false
  const json = (status: number, data: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => data }) as Response
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url === '/api/calendar/connections')
      return json(200, {
        providers: [{ id: 'icloud', label: 'iCloud Calendar' }],
        connections: connected ? [ICLOUD] : [],
      })
    if (url === '/api/calendar/connections/icloud/credentials') {
      if (connectAnswer.status < 300) connected = true
      return json(connectAnswer.status, connectAnswer.body)
    }
    if (url.endsWith('/calendars'))
      return json(200, { calendars: [{ id: 'https://p42-caldav.icloud.com/1/calendars/home/', name: 'Home', primary: true }] })
    return json(404, {})
  }) as unknown as typeof fetch
  return calls
}

const assign = jest.fn()
beforeAll(() => {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, assign, search: '', href: 'http://localhost/dashboard/settings' },
    writable: true,
  })
})

async function openForm() {
  render(<CalendarSyncSection />)
  const button = await screen.findByRole('button', { name: 'Connect iCloud Calendar' })
  await userEvent.click(button)
  return screen.getByTestId('icloud-connect-form')
}

it('opens a form with a how-to and a link to appleid.apple.com, never an OAuth redirect', async () => {
  const calls = mockApi({ status: 201, body: { connection: ICLOUD } })
  await openForm()
  expect(screen.getByRole('link', { name: /appleid\.apple\.com/ })).toHaveAttribute(
    'href',
    'https://appleid.apple.com/account/manage',
  )
  expect(screen.getByLabelText('App-specific password')).toHaveAttribute('type', 'password')
  expect(calls.some((c) => c.url.endsWith('/start'))).toBe(false)
  expect(assign).not.toHaveBeenCalled()
})

it('connects and opens the calendar picker', async () => {
  const calls = mockApi({ status: 201, body: { connection: ICLOUD } })
  await openForm()
  await userEvent.type(screen.getByLabelText('Apple ID email'), 'pat@example.test')
  await userEvent.type(screen.getByLabelText('App-specific password'), FAKE_APP_PASSWORD)
  await userEvent.click(screen.getByRole('button', { name: 'Check and connect' }))
  await waitFor(() => expect(screen.getByLabelText('Calendar to sync')).toBeInTheDocument())
  const post = calls.find((c) => c.url.endsWith('/credentials'))!
  expect(post.method).toBe('POST')
  expect(post.body).toEqual({ apple_id: 'pat@example.test', app_password: FAKE_APP_PASSWORD })
  expect(screen.queryByTestId('icloud-connect-form')).not.toBeInTheDocument()
  expect(screen.getByText('Calendar connected.')).toBeInTheDocument()
})

it('explains a rejected password and keeps the form open', async () => {
  mockApi({ status: 400, body: { error: 'x', code: 'icloud_rejected' } })
  await openForm()
  await userEvent.type(screen.getByLabelText('Apple ID email'), 'pat@example.test')
  await userEvent.type(screen.getByLabelText('App-specific password'), FAKE_APP_PASSWORD)
  await userEvent.click(screen.getByRole('button', { name: 'Check and connect' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Apple did not accept')
  expect(screen.getByTestId('icloud-connect-form')).toBeInTheDocument()
})

it('cancel closes the form without calling the API', async () => {
  const calls = mockApi({ status: 201, body: { connection: ICLOUD } })
  await openForm()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByTestId('icloud-connect-form')).not.toBeInTheDocument()
  expect(calls.some((c) => c.url.endsWith('/credentials'))).toBe(false)
})
