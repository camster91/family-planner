/**
 * @jest-environment jsdom
 */
// The privacy policy and terms are plain-language pages for Herewoven with a
// summary, a table of contents, site navigation and a main landmark. They
// describe the current Cloudflare hosting, not the retired self-hosted setup.
import * as React from 'react'
import { render, screen, within } from '@testing-library/react'
import PrivacyPage from '../page'
import TermsPage from '../../terms/page'
import AiAppsPage from '../../ai-apps/page'
import JoinLayout from '../../join/layout'

describe.each([
  ['privacy', PrivacyPage, 'Privacy Policy'],
  ['terms', TermsPage, 'Terms of Service'],
  ['AI apps', AiAppsPage, 'Use Herewoven with Claude or ChatGPT'],
] as const)('%s page', (_name, Page, title) => {
  it('has one main landmark, a summary, contents and a way back to the site', () => {
    render(<Page />)
    const main = screen.getByRole('main')
    expect(within(main).getByRole('heading', { level: 1, name: title })).toBeTruthy()
    expect(within(main).getByRole('heading', { name: 'The short version' })).toBeTruthy()
    const contents = within(main).getByRole('navigation', { name: 'On this page' })
    const anchors = within(contents).getAllByRole('link')
    expect(anchors.length).toBeGreaterThan(3)
    for (const anchor of anchors) {
      const id = anchor.getAttribute('href')!.slice(1)
      expect(document.getElementById(id)).not.toBeNull()
    }
    const site = screen.getByRole('navigation', { name: 'Site' })
    expect(within(site).getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/')
    expect(document.body.textContent).toContain('Herewoven')
    expect(document.body.textContent).not.toContain('Family Planner')
  })

  it('leaves out retired hosting details and implementation trivia', () => {
    render(<Page />)
    const text = document.body.textContent ?? ''
    for (const stale of ['PostgreSQL', 'self-hosted', 'bcrypt', 'JWT', 'CSRF', '/api/', 'daily backups', 'Backed up daily']) {
      expect(text).not.toContain(stale)
    }
  })
})

describe('privacy page facts', () => {
  it('describes the current hosting and rights as things done in Settings', () => {
    render(<PrivacyPage />)
    const text = document.body.textContent ?? ''
    expect(text).toContain('Cloudflare Workers')
    expect(text).toContain('Cloudflare D1')
    expect(text).toContain('private Cloudflare R2')
    expect(text).toContain('Data Export')
    expect(text).toContain('Delete Account')
    for (const fact of ['Anthropic', 'Open-Meteo', 'Mailgun', '90 days', '12 months', '13 months', 'under 13', 'Limited Use']) {
      expect(text).toContain(fact)
    }
    // AI: household-connected providers and app-provided Claude, both off by default.
    for (const fact of ['DeepSeek', 'Quick capture', 'The Assistant', 'Smart helpers', 'stays off for your household until a parent turns on', 'A parent can connect an AI app they already use', 'This can include your children', 'Teens and children can']) {
      expect(text).toContain(fact)
    }
    // What we keep: the sensitive categories the schema actually stores.
    for (const fact of ['Emergency cards', 'Sick days and medicines', 'Money:', 'Addresses', 'Phone numbers', 'Ages and birthdays', 'Feedback you send']) {
      expect(text).toContain(fact)
    }
    // iCloud calendar sync is gated off (FAMILY_ICLOUD_CALENDAR_SYNC_READY).
    expect(text).toContain('Syncing with an iCloud calendar is turned off for now')
    expect(text).toContain('app-specific password')
    // Open Food Facts barcode lookup is gated off and sends the barcode only.
    expect(text).toContain('Looking up food by barcode is turned off for now')
    expect(text).toContain('sends only that barcode number to Open Food Facts')
    // Rate-limit counters hold IP addresses; windows are 15 minutes to 1 hour.
    expect(text).toContain('internet (IP) address')
    expect(text).toContain('between 15 minutes and one hour')
    // Android RECORD_AUDIO: on-device recognition only (LocalVoicePlugin.java);
    // the browser path uses the browser's own speech service.
    expect(text).toContain('the sound does not leave the device')
    expect(text).toContain('own speech service instead')
    // Settings links in the app point at this anchor.
    expect(document.getElementById('beta-usage-counts')).not.toBeNull()
  })
})

it('gives /join a main landmark', () => {
  render(
    <JoinLayout>
      <p>Join</p>
    </JoinLayout>,
  )
  expect(within(screen.getByRole('main')).getByText('Join')).toBeTruthy()
})
