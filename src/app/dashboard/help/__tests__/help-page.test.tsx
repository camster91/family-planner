/**
 * @jest-environment jsdom
 */
// Help page (#146): renders every section, links only to real pages, and shows
// the support address from src/lib/support.ts, or plain "coming soon" text
// while it is not set. Parents and teens (O-37) reach it from the user menu;
// children do not. A teen sees parent-only pages named, never linked.
import * as React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import HelpPage from '../page'
import HelpContent from '../HelpContent'
import DashboardNav from '@/components/layout/DashboardNav'
import { SUPPORT_EMAIL, SUPPORT_EMAIL_PENDING_TEXT, supportEmail } from '@/lib/support'
import type { NavUser } from '@/types'
import { defaultFeatures } from '@/lib/features'
let mockHelpFeatures = defaultFeatures()

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: any) => (
    <a href={typeof href === 'string' ? href : String(href)} {...rest}>
      {children}
    </a>
  ),
}))
jest.mock('@/components/providers/features-provider', () => {
  return { useFeatures: () => ({ features: mockHelpFeatures }) }
})
jest.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))
jest.mock('@/lib/offline-queue-browser', () => ({ clearAllPersonQueues: async () => undefined }))
// The server page reads the viewer's role from the database.
let mockRole: string = 'parent'
jest.mock('@/lib/supabase/server', () => ({
  getServerUser: async () => ({ id: 'u1', email: 'u1@example.test', role: 'parent', family_id: 'f1' }),
}))

beforeEach(() => {
  mockRole = 'parent'
  mockHelpFeatures = defaultFeatures()
})

async function section(name: string) {
  const heading = screen.getByRole('heading', { level: 2, name })
  const details = heading.closest('details')!
  if (!details.open) await userEvent.click(heading.closest('summary')!)
  return details
}
async function openSections() {
  for (const heading of screen.getAllByRole('heading', { level: 2 })) {
    const details = heading.closest('details')
    if (details && !details.open) await userEvent.click(heading.closest('summary')!)
  }
}

describe('Help page', () => {
  it('shows a mailto link once a support email is set', async () => {
    render(<HelpContent supportEmail="  help@example.test " />)
    await section('Contact support')
    const link = screen.getByRole('link', { name: 'help@example.test' })
    expect(link.getAttribute('href')).toBe('mailto:help@example.test')
    expect(screen.queryByText(SUPPORT_EMAIL_PENDING_TEXT)).toBeNull()
  })
  it('treats a blank support email as unset', () => {
    expect(supportEmail('')).toBeNull()
    expect(supportEmail('   ')).toBeNull()
    expect(supportEmail('a@example.test')).toBe('a@example.test')
  })
})

describe('DashboardNav user menu: Help', () => {
  const user = (role: NavUser['role']): NavUser =>
    ({ id: 'u1', name: 'Sam Example', role, avatar_url: null }) as NavUser

  it('links a parent to /dashboard/help', async () => {
    render(<DashboardNav user={user('parent')} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /User menu$/ }))
    const link = screen.getByRole('link', { name: 'Help' })
    expect(link.getAttribute('href')).toBe('/dashboard/help')
    expect(link.className).toContain('min-h-[44px]')
  })

  it('links a teen to /dashboard/help too (O-37)', async () => {
    render(<DashboardNav user={user('teen')} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /User menu$/ }))
    expect(screen.getByRole('link', { name: 'Help' }).getAttribute('href')).toBe('/dashboard/help')
  })

  it('does not show Help to a child (not on the kid allowlist)', async () => {
    render(<DashboardNav user={user('child')} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /User menu$/ }))
    expect(screen.queryByRole('link', { name: 'Help' })).toBeNull()
  })
})

it('does not expose personal sync diagnostics to a child', () => {
  render(<HelpContent role="child" userId="child-viewer" />)
  expect(screen.queryByRole('button', { name: 'View sync details' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'appDiagnostics.title' })).toBeNull()
})

// Report / Suggest moved off every page (it was a floating pill) into Help
// and the user menu. The feature and its form stay the same.
it('opens the private Report / Suggest form from Help', async () => {
  const { REPORT_OPEN_EVENT } = jest.requireActual('@/lib/report-launcher')
  const opened = jest.fn()
  window.addEventListener(REPORT_OPEN_EVENT, opened)
  try {
    render(<HelpContent role="parent" />)
    const section = screen.getByRole('heading', { level: 2, name: 'Report a problem or suggest an idea' }).closest('details')!
    const button = within(section).getByRole('button', { name: 'Report / Suggest' })
    expect(button.className).toContain('min-h-[44px]')
    await userEvent.click(button)
    expect(opened).toHaveBeenCalledTimes(1)
  } finally {
    window.removeEventListener(REPORT_OPEN_EVENT, opened)
  }
})
