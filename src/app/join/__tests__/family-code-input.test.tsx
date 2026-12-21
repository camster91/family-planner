/**
 * @jest-environment jsdom
 */
// The family code field is set up for typing a code read aloud on a phone:
// capitals keyboard, no autocomplete or spellcheck, room for old 24/25-char
// codes with separators. What the person typed is sent as is; the server
// normalizes it (src/lib/family-code.ts).
import * as React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nProvider, useTranslation } from '@/i18n'

const push = jest.fn()
const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }))
const releaseBeforeNavigation = jest.fn(async () => true)
jest.mock('@/components/layout/pending-form-navigation', () => ({
  usePendingFormNavigationController: () => ({ releaseBeforeNavigation }),
}))

import JoinFamilyPage from '../page'

const READY = 'Who is joining? Your role in the family follows what you pick.'

const renderJoin = () => render(<I18nProvider locale="en"><JoinFamilyPage /></I18nProvider>)

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response
let calls: Array<{ url: string; body?: string }>

beforeEach(() => {
  calls = []
  push.mockClear()
  refresh.mockClear()
  releaseBeforeNavigation.mockClear()
  window.history.replaceState(null, '', '/join')
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, body: init?.body as string | undefined })
    if (url === '/api/auth/me') return reply({ user: { id: 'k1' } })
    if (url.startsWith('/api/family/lookup')) return reply({ family: { name: 'The Smiths' } })
    if (url === '/api/family/join') return reply({ familyName: 'The Smiths' })
    return reply({})
  }) as unknown as typeof fetch
})

it('sets the field up for typing a code on a phone', () => {
  renderJoin()
  const input = screen.getByLabelText('Family Code') as HTMLInputElement
  expect(input.getAttribute('autocapitalize')).toBe('characters')
  expect(input.getAttribute('autocomplete')).toBe('off')
  expect(input.getAttribute('spellcheck')).toBe('false')
  expect(input.getAttribute('inputmode')).toBe('text')
  // An old 25-char cuid grouped in 4s with separators still fits.
  expect(input.maxLength).toBeGreaterThanOrEqual(32)
  const hint = document.getElementById(input.getAttribute('aria-describedby')!)
  expect(hint?.textContent).toBe('Capitals, spaces and dashes don’t matter.')
})

it('looks up and joins with the code as typed (XXXX-XXXX-XXXX)', async () => {
  const user = userEvent.setup()
  renderJoin()
  await user.type(screen.getByLabelText('Family Code'), 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText(READY)
  await user.click(screen.getByRole('radio', { name: /child or teen/ }))
  expect(calls.some((c) => c.url === '/api/family/lookup?code=K7QM-4XPD-2HNA')).toBe(true)

  await user.click(screen.getByRole('button', { name: 'Join The Smiths' }))
  await screen.findByText('Successfully joined The Smiths!')
  const joinCall = calls.find((c) => c.url === '/api/family/join')
  expect(JSON.parse(joinCall!.body!)).toEqual({ inviteCode: 'K7QM-4XPD-2HNA', joinAs: 'child' })
})

// A second parent (a spouse) joins by code the obvious way and stays a
// parent. Nothing is picked for them, so Join waits for their choice.
it('asks who is joining before a code join and sends the choice', async () => {
  const user = userEvent.setup()
  renderJoin()
  await user.type(screen.getByLabelText('Family Code'), 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  const group = await screen.findByRole('radiogroup', { name: READY })
  const parent = screen.getByRole('radio', { name: /I’m a parent or guardian/ }) as HTMLInputElement
  const child = screen.getByRole('radio', { name: /I’m a child or teen/ }) as HTMLInputElement
  expect(group).toBeTruthy()
  expect(parent.checked).toBe(false)
  expect(child.checked).toBe(false)
  const join = screen.getByRole('button', { name: 'Join The Smiths' }) as HTMLButtonElement
  expect(join.disabled).toBe(true)
  await user.click(join)
  expect(calls.some((c) => c.url === '/api/family/join')).toBe(false)

  await user.click(parent)
  expect(join.disabled).toBe(false)
  await user.click(join)
  await screen.findByText('Successfully joined The Smiths!')
  const joinCall = calls.find((c) => c.url === '/api/family/join')
  expect(JSON.parse(joinCall!.body!)).toEqual({ inviteCode: 'K7QM-4XPD-2HNA', joinAs: 'parent' })
})

it('tells people that parents and kids both join here', () => {
  renderJoin()
  expect(screen.getByText(/Parents and kids both join here\./)).toBeTruthy()
  expect(screen.queryByText(/Ready to join as a child or teen/)).toBeNull()
})

it('says nothing scary when a signed-out person opens a code link', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push({ url })
    if (url.startsWith('/api/family/lookup')) return reply({ error: 'Unauthorized' }, 401)
    if (url === '/api/auth/me') return reply({ error: 'Unauthorized' }, 401)
    return reply({})
  }) as unknown as typeof fetch
  window.history.replaceState(null, '', '/join?code=K7QM-4XPD-2HNA')
  renderJoin()
  await waitFor(() => expect(calls.some((c) => c.url.startsWith('/api/family/lookup'))).toBe(true))
  expect(screen.queryByText('Unauthorized')).toBeNull()
  expect((screen.getByLabelText('Family Code') as HTMLInputElement).value).toBe('K7QM-4XPD-2HNA')
  expect(screen.getByRole('status').textContent).toContain('Sign in to continue joining this family.')
  expect(screen.getByRole('link', { name: 'Sign in to join' }).getAttribute('href')).toBe(
    '/login?redirect=%2Fjoin%3Fcode%3DK7QM-4XPD-2HNA',
  )
  expect(screen.queryByRole('button', { name: 'Sign in to join' })).toBeNull()
})

it('offers a signed-out person a new account that keeps the code, as well as sign-in', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push({ url })
    if (url.startsWith('/api/family/lookup')) return reply({ error: 'Unauthorized' }, 401)
    if (url === '/api/auth/me') return reply({ error: 'Unauthorized' }, 401)
    return reply({})
  }) as unknown as typeof fetch
  const user = userEvent.setup()
  renderJoin()
  await user.type(screen.getByLabelText('Family Code'), 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  // Same-origin path only: the code goes to our own sign-up page, nowhere else.
  const create = await screen.findByRole('link', { name: 'Create an account' })
  expect(create.getAttribute('href')).toBe('/register?redirect=%2Fjoin%3Fcode%3DK7QM-4XPD-2HNA')
  expect(screen.getByRole('link', { name: 'Sign in to join' }).getAttribute('href')).toBe(
    '/login?redirect=%2Fjoin%3Fcode%3DK7QM-4XPD-2HNA',
  )
  expect(calls.some((c) => c.url === '/api/family/join')).toBe(false)
})

it('uses one Continue button: the first press checks the code, the next confirms the join', async () => {
  const user = userEvent.setup()
  renderJoin()
  expect(screen.queryByRole('button', { name: /Check/ })).toBeNull()
  expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true)
  await user.type(screen.getByLabelText('Family Code'), 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText(READY)
  await user.click(screen.getByRole('radio', { name: /child or teen/ }))
  expect(calls.some((c) => c.url === '/api/family/join')).toBe(false)
  // Still one button, now naming the family it joins.
  expect(screen.getAllByRole('button')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Join The Smiths' }))
  await screen.findByText('Successfully joined The Smiths!')
  expect(calls.filter((c) => c.url === '/api/family/join')).toHaveLength(1)
})

it('editing the code after a check goes back to Continue (check again)', async () => {
  const user = userEvent.setup()
  renderJoin()
  const input = screen.getByLabelText('Family Code')
  await user.type(input, 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('button', { name: 'Join The Smiths' })
  await user.type(input, 'X')
  expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Join The Smiths' })).toBeNull()
})

it('releases the pending guard before a signed-out code redirect', async () => {
  let authReads = 0
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, body: init?.body as string | undefined })
    if (url === '/api/auth/me') {
      authReads += 1
      return reply(
        authReads === 1 ? { user: { id: 'k1' } } : { error: 'Unauthorized' },
        authReads === 1 ? 200 : 401,
      )
    }
    if (url.startsWith('/api/family/lookup')) return reply({ family: { name: 'The Smiths' } })
    return reply({})
  }) as unknown as typeof fetch

  const user = userEvent.setup()
  renderJoin()
  await user.type(screen.getByLabelText('Family Code'), 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText(READY)
  await user.click(screen.getByRole('radio', { name: /child or teen/ }))
  await user.click(screen.getByRole('button', { name: 'Join The Smiths' }))

  expect(releaseBeforeNavigation).toHaveBeenCalledTimes(1)
  expect(releaseBeforeNavigation.mock.invocationCallOrder[0]).toBeLessThan(
    push.mock.invocationCallOrder[0],
  )
  expect(push).toHaveBeenCalledWith('/login?redirect=%2Fjoin%3Fcode%3DK7QM-4XPD-2HNA')
  expect((screen.getByRole('button', { name: /Joining/ }) as HTMLButtonElement).disabled).toBe(true)
})

// Source cases authored for deferred QA; not executed in this pass.
it('discards a previous-code lookup after the typed code changes', async () => {
  let finishFirst!: (value: Response) => void
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/auth/me') return reply({ user: { id: 'fixture-user' } })
    if (url.includes('FIRST-CODE-123')) return new Promise<Response>(resolve => { finishFirst = resolve })
    if (url.startsWith('/api/family/lookup')) return reply({ family: { name: 'Current fixture family' } })
    throw new Error('Unexpected fixture request')
  }) as unknown as typeof fetch
  const user = userEvent.setup()
  renderJoin()
  const input = screen.getByLabelText('Family Code')
  await user.type(input, 'FIRST-CODE-123')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.clear(input)
  await user.type(input, 'SECOND-CODE-123')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('Current fixture family')
  await act(async () => { finishFirst(reply({ family: { name: 'Stale fixture family' } })) })
  expect(screen.queryByText('Stale fixture family')).toBeNull()
  expect(screen.getByText('Current fixture family')).toBeTruthy()
  expect((input as HTMLInputElement).value).toBe('SECOND-CODE-123')
})
function LanguageControl() {
  const { setLocale } = useTranslation()
  return <button onClick={() => setLocale('es')}>Fixture language</button>
}
it('changes mounted join labels without re-reading auth or looking up the code again', async () => {
  const user = userEvent.setup()
  render(<I18nProvider locale="en" persistLocale={false}>
    <LanguageControl /><JoinFamilyPage />
  </I18nProvider>)
  const input = screen.getByLabelText('Family Code')
  await user.type(input, 'K7QM-4XPD-2HNA')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('The Smiths')
  const before = calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Fixture language' }))
  expect(screen.getByLabelText('Código de familia')).toBe(input)
  expect((input as HTMLInputElement).value).toBe('K7QM-4XPD-2HNA')
  expect(screen.getByText('The Smiths')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Unirse a The Smiths' })).toBeTruthy()
  expect(calls).toHaveLength(before)
})
