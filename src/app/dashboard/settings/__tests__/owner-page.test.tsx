/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import * as React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import OwnerClient from '../owner/OwnerClient'

type Reply = { status?: number; body: unknown }
const off = { state: 'off', hint: null }
const settings = (over: Record<string, unknown> = {}) => ({
  services: { mailgun: off, anthropic: off, google: off, microsoft: off, support: off, chatgpt: off, ...over },
  redirects: { google: 'https://herewoven.com/google/callback', microsoft: null },
})
let sent: Array<{ url: string; method: string; body: unknown }> = []
let replies: Record<string, Reply> = {}

beforeEach(() => {
  sent = []
  replies = { 'GET /api/platform/settings': { body: settings() }, 'GET /api/platform/sample-household': { body: { sample: null } } }
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    sent.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const { status = 200, body } = replies[`${method} ${url}`]
    return { ok: status < 400, status, json: async () => body }
  }) as unknown as typeof fetch
})

const card = (name: string) => within(screen.getByRole('region', { name }))
async function open() {
  render(<OwnerClient />)
  await screen.findByRole('region', { name: 'Email (Mailgun)' })
}

it('saves one pasted key, asks which domain when there are two, then shows it as on', async () => {
  await open()
  const mail = card('Email (Mailgun)')
  const key = mail.getByLabelText('API key')
  expect(key).toHaveAttribute('type', 'password')
  fireEvent.change(key, { target: { value: 'the-key' } })
  replies['PUT /api/platform/settings'] = { status: 409, body: { code: 'CHOOSE_DOMAIN', options: ['a.test', 'b.test'] } }
  fireEvent.click(mail.getByRole('button', { name: 'Save' }))
  const pick = await mail.findByRole('button', { name: 'b.test' })
  replies['PUT /api/platform/settings'] = { body: settings({ mailgun: { state: 'saved', hint: 'herewoven <noreply@b.test>' } }) }
  fireEvent.click(pick)
  await mail.findByText('herewoven <noreply@b.test>')
  expect(sent.at(-1)?.body).toEqual({ service: 'mailgun', values: { MAILGUN_API_KEY: 'the-key', MAILGUN_DOMAIN: 'b.test' } })
  expect(mail.getByText('On')).toBeInTheDocument()
  expect(mail.queryByLabelText('API key')).toBeNull()
})

it('says plainly when a key is refused', async () => {
  await open()
  const ai = card('AI helpers (Claude)')
  fireEvent.change(ai.getByLabelText('Claude API key'), { target: { value: 'bad' } })
  replies['PUT /api/platform/settings'] = { status: 400, body: { code: 'KEY_REFUSED' } }
  fireEvent.click(ai.getByRole('button', { name: 'Save' }))
  expect(await ai.findByRole('alert')).toHaveTextContent('The service didn’t accept that key.')
})

it('shows the sample password once and the address to add in Google', async () => {
  await open()
  expect(card('Google Calendar').getByText('https://herewoven.com/google/callback')).toBeInTheDocument()
  const sample = card('Sample family for app reviewers')
  replies['POST /api/platform/sample-household'] = { body: { sample: { email: 'reviewer@review.invalid', expiresAt: '2027-03-23T12:00:00.000Z' }, password: 'shown-once' } }
  await act(async () => void fireEvent.click(sample.getByRole('button', { name: 'Make sample family' })))
  await waitFor(() => expect(sample.getByText('shown-once')).toBeInTheDocument())
  expect(sample.getByRole('button', { name: 'Copy: Password' })).toBeInTheDocument()
  replies['DELETE /api/platform/sample-household'] = { body: { sample: null } }
  fireEvent.click(sample.getByRole('button', { name: 'Turn off' }))
  await waitFor(() => expect(sample.queryByText('shown-once')).toBeNull())
})
