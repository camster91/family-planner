import type { Metadata } from 'next'
import { getServerUser } from '@/lib/supabase/server'
import { withD1ReadClient } from '@/lib/cloudflare/read-client'
import { currentSupportEmail } from '@/lib/support'
import HelpContent from './HelpContent'

export const metadata: Metadata = { title: 'Help' }

/**
 * Help and support for beta families (#146). Content: ./HelpContent.tsx.
 * Parents and teens (O-37) open it. The role is read from the database (like
 * the dashboard layout) only to decide which page names are links.
 */
export default async function HelpPage() {
  const sessionUser = await getServerUser()
  let role = sessionUser?.role
  if (sessionUser) {
    const current = await withD1ReadClient((db) => db.user.findUnique({ where: { id: sessionUser.id }, select: { role: true } }))
    role = current?.role ?? role
  }
  return <HelpContent supportEmail={currentSupportEmail()} role={role} userId={sessionUser?.id} />
}
