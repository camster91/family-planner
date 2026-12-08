/**
 * @jest-environment jsdom
 */
// Settings → Connected calendars (#264): hidden while the API is off, and the
// basic connect / choose / sync / disconnect flow against a mocked API.
import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CalendarSyncSection from '../CalendarSyncSection'

type Call = { url: string; method: string; body: unknown }

const MINE = {
  id: 'conn-1',
  provider: 'google',
  provider_label: 'Google Calendar',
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

function mockApi(listStatus = 200, connections: unknown[] = [MINE]) {
  const calls: Call[] = []
  const json = (status: number, data: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => data }) as Response
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url === '/api/calendar/connections')
      return listStatus === 200
        ? json(200, {
            providers: [
              { id: 'google', label: 'Google Calendar' },
              { id: 'microsoft', label: 'Outlook / Microsoft 365' },
            ],
            connections,
          })
        : json(listStatus, { error: 'Not found' })
    if (url.endsWith('/calendars'))
      return json(200, { calendars: [{ id: 'primary', name: 'Home', primary: true }] })
    if (method === 'PATCH')
      return json(200, { connection: { ...MINE, calendar_id: 'primary', calendar_name: 'Home' } })
    if (url.endsWith('/sync'))
      return json(200, {
        result: { status: 'ok', pulled: { created: 2, updated: 0, deleted: 0 }, pushed: { created: 0, updated: 1, deleted: 0 } },
        connection: { ...MINE, calendar_id: 'primary', calendar_name: 'Home', status: 'ok', last_synced_at: new Date().toISOString() },
      })
    if (method === 'DELETE') return json(200, { success: true, removed_events: 2 })
    return json(404, {})
  }) as unknown as typeof fetch
  return calls
}

describe('CalendarSyncSection', () => {
  it('renders nothing while calendar sync is not configured (API 404)', async () => {
    const calls = mockApi(404)
    const { container } = render(<CalendarSyncSection />)
    await waitFor(() => expect(calls).toHaveLength(1))
    // The call is recorded before its 404 is applied; wait for the result,
    // not the request (under CI load the "Loading" state was still shown).
    await waitFor(() => expect(container.innerHTML).toBe(''))
    expect(calls).toHaveLength(1)
  })

  it("keeps a transient load failure visible with a retry action", async () => {
    let attempts = 0;
    const json = (status: number, data: unknown) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => data,
      }) as Response;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("/api/calendar/connections");
      attempts += 1;
      return attempts === 1
        ? json(503, { error: "Unavailable" })
        : json(200, {
            providers: [
              { id: "google", label: "Google Calendar" },
              { id: "microsoft", label: "Outlook / Microsoft 365" },
            ],
            connections: [MINE],
          });
    }) as unknown as typeof fetch;

    render(<CalendarSyncSection />);
    expect(
      await screen.findByRole("heading", { name: "Connected calendars" }),
    ).toBeTruthy();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load connected calendars. Try again.",
    );
    expect(
      screen.getByRole("button", { name: "Retry connected calendars" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Sync now: Google Calendar" }),
    ).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Retry connected calendars" }),
    );
    expect(
      await screen.findByRole("button", {
        name: "Choose calendar for Google Calendar",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("Choose a calendar to start syncing."),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(attempts).toBe(2);
  });

  it("keeps confirmed connection controls when a later refresh fails", async () => {
    let attempts = 0;
    const json = (status: number, data: unknown) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => data,
      }) as Response;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("/api/calendar/connections");
      attempts += 1;
      return attempts === 1
        ? json(200, {
            providers: [
              { id: "google", label: "Google Calendar" },
              { id: "microsoft", label: "Outlook / Microsoft 365" },
            ],
            connections: [
              { ...MINE, calendar_id: "primary", calendar_name: "Home" },
            ],
          })
        : json(503, { error: "Unavailable" });
    }) as unknown as typeof fetch;

    const view = render(
      <CalendarSyncSection onProviderReturn={() => undefined} />,
    );
    expect(
      await screen.findByRole("button", { name: "Sync now: Google Calendar" }),
    ).toBeTruthy();

    // A provider-return callback identity change represents the settings host
    // asking the section to refresh after it was already loaded.
    view.rerender(<CalendarSyncSection onProviderReturn={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load connected calendars. Try again.",
    );
    expect(
      screen.getByRole("button", { name: "Retry connected calendars" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Sync now: Google Calendar" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Disconnect Google Calendar" }),
    ).toBeDisabled();
    expect(attempts).toBe(2);
  });

  it("treats a malformed response as a retryable load failure", async () => {
    let attempts = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("/api/calendar/connections");
      attempts += 1;
      if (attempts === 1)
        return {
          ok: true,
          status: 200,
          json: async () => ({ providers: null, connections: "not-a-list" }),
        } as Response;
      return {
        ok: true,
        status: 200,
        json: async () => ({ providers: [], connections: [] }),
      } as Response;
    }) as unknown as typeof fetch;

    render(<CalendarSyncSection />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load connected calendars. Try again.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Retry connected calendars" }),
    );
    expect(
      await screen.findByText(
        "Connect your own Google or Outlook calendar and events show up in both places.",
      ),
    ).toBeTruthy();
    expect(attempts).toBe(2);
  });
  it('offers only providers not yet connected, lets the owner choose a calendar, sync and disconnect', async () => {
    const calls = mockApi()
    render(<CalendarSyncSection />)
    expect(await screen.findByText('Choose a calendar to start syncing.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Connect Google Calendar/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Connect Outlook/ })).toBeTruthy()
    expect(screen.getByText('Choose a calendar to start syncing.')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Choose calendar for Google Calendar' }))
    expect((await screen.findByLabelText<HTMLSelectElement>('Calendar to sync')).value).toBe('primary')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByText('Synced: 2 changes in, 1 out.')).toBeTruthy())
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ calendar_id: 'primary' })

    await userEvent.click(screen.getByRole('button', { name: 'Disconnect Google Calendar' }))
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(screen.getByText('Disconnected Google Calendar.')).toBeTruthy())
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/calendar/sync-connections/conn-1')).toBe(true)
  })

  it("another parent's connection shows who connected it and cannot be reconfigured", async () => {
    mockApi(200, [{ ...MINE, calendar_id: 'primary', calendar_name: 'Work', is_mine: false, owner: { id: 'u2', name: 'Sam' } }])
    render(<CalendarSyncSection />)
    expect(await screen.findByText('Connected by Sam')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Change calendar/ })).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.getByRole('button', { name: 'Sync now: Google Calendar' })).toBeTruthy()
  })

  it('with no connection: one plain line and the two connect buttons', async () => {
    mockApi(200, [])
    render(<CalendarSyncSection />)
    expect(await screen.findByText('Connect your own Google or Outlook calendar and events show up in both places.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Connect Google Calendar' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Connect Outlook' })).toBeTruthy()
  })

  it('straight back from the provider, the calendar choice opens by itself', async () => {
    mockApi()
    window.history.replaceState(null, '', '/dashboard/settings?calendar_sync=connected')
    try {
      render(<CalendarSyncSection />)
      expect(await screen.findByText('Calendar connected.')).toBeTruthy()
      expect((await screen.findByLabelText<HTMLSelectElement>('Calendar to sync')).value).toBe('primary')
      expect(window.location.search).toBe('')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('a refused permission says what to do', async () => {
    mockApi(200, [])
    window.history.replaceState(null, '', '/dashboard/settings?calendar_sync=scope')
    try {
      render(<CalendarSyncSection />)
      expect(await screen.findByText(/Try again and tick every box/)).toBeTruthy()
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('revoked access: the owner gets Reconnect, another parent is told who to ask', async () => {
    const revoked = {
      ...MINE,
      calendar_id: 'primary',
      calendar_name: 'Home',
      status: 'reauth_required',
      last_error: 'Reconnect this calendar to keep it in sync.',
    }
    mockApi(200, [revoked])
    const { unmount } = render(<CalendarSyncSection />)
    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeTruthy()
    expect(screen.getByText(/Reconnect this calendar to keep it in sync/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Sync now: Google Calendar/ })).toBeNull()
    unmount()

    mockApi(200, [{ ...revoked, is_mine: false, owner: { id: 'u2', name: 'Sam' } }])
    render(<CalendarSyncSection />)
    expect(await screen.findByText(/Sam needs to reconnect this calendar\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull()
  })
})


it('does not save or sync an old calendar when no writable calendars remain', async () => {
  const calls = mockApi(200, [{ ...MINE, calendar_id: 'old-calendar', calendar_name: 'Old calendar' }])
  const original = global.fetch
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/calendars'))
      return { ok: true, status: 200, json: async () => ({ calendars: [] }) } as Response
    return original(input, init)
  }) as unknown as typeof fetch
  render(<CalendarSyncSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Change calendar for Google Calendar' }))
  await screen.findByText('No calendars you can edit were found.')
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
  expect(save.disabled).toBe(true)
  await userEvent.click(save)
  expect(calls.filter((call) => call.method !== 'GET')).toEqual([])
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByText(/Old calendar/)).toBeTruthy()
})

describe('calendar command response confirmation', () => {
  it.each([
    {},
    { connection: { ...MINE, id: 'another-connection' }, result: { status: 'ok' } },
    { connection: MINE, result: { status: 'ok', pulled: { created: '2', updated: 0, deleted: 0 }, pushed: { created: 0, updated: 0, deleted: 0 } } },
    { connection: MINE, result: { status: 'ok', pulled: { created: -1, updated: 0, deleted: 0 }, pushed: { created: 0, updated: 0, deleted: 0 } } },
  ])('keeps confirmed rows and requires a fresh read after an invalid sync reply', async body => {
    const calls = mockApi(200, [{ ...MINE, calendar_id: 'primary', calendar_name: 'Home', status: 'ok' }])
    const original = global.fetch
    global.fetch = jest.fn(async (input, init) => String(input).endsWith('/sync')
      ? ({ ok: true, status: 200, json: async () => body }) as Response
      : original(input, init)) as typeof fetch
    render(<CalendarSyncSection />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now: Google Calendar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm the calendar change.')
    expect(screen.getByText('Google Calendar · Home')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sync now: Google Calendar' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry connected calendars' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync now: Google Calendar' })).toBeEnabled())
    expect((global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith('/sync'))).toHaveLength(1)
    expect(calls.filter(call => call.method === 'GET')).toHaveLength(2)
  })

  it('does not treat malformed remote calendars as a genuinely empty picker', async () => {
    mockApi(); const original = global.fetch
    global.fetch = jest.fn(async (input, init) => String(input).endsWith('/calendars')
      ? ({ ok: true, status: 200, json: async () => ({ calendars: [{ id: 'primary', name: { private: 'provider payload' }, primary: true }] }) }) as Response
      : original(input, init)) as typeof fetch
    render(<CalendarSyncSection />)
    await userEvent.click(await screen.findByRole('button', { name: /Choose calendar/ }))
    expect(await screen.findByText('Could not load your calendars')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByText('provider payload')).toBeNull()
  })
})

it('does not remove a connection after an unconfirmed disconnect and never resends it', async () => {
  mockApi(200, [{ ...MINE, calendar_id: 'primary', calendar_name: 'Home' }]); const original = global.fetch
  global.fetch = jest.fn(async (input, init) => init?.method === 'DELETE'
    ? ({ ok: true, status: 200, json: async () => ({}) }) as Response
    : original(input, init)) as typeof fetch
  render(<CalendarSyncSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Disconnect Google Calendar' }))
  await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm the calendar change.')
  expect(screen.getByText('Google Calendar · Home')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Retry connected calendars' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Disconnect Google Calendar' })).toBeEnabled())
  expect((global.fetch as jest.Mock).mock.calls.filter(([,init]) => init?.method === 'DELETE')).toHaveLength(1)
})

it('keeps the chosen calendar open after a malformed save instead of starting sync', async () => {
  mockApi(); const original = global.fetch
  global.fetch = jest.fn(async (input, init) => init?.method === 'PATCH'
    ? ({ ok: true, status: 200, json: async () => ({ connection: { id: 'conn-1' } }) }) as Response
    : original(input, init)) as typeof fetch
  render(<CalendarSyncSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Choose calendar for Google Calendar' }))
  expect(await screen.findByLabelText('Calendar to sync')).toHaveValue('primary')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm the calendar change.')
  expect(screen.getByLabelText('Calendar to sync')).toHaveValue('primary')
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).endsWith('/sync'))).toBe(false)
})
