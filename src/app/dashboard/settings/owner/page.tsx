import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getServerUser } from '@/lib/supabase/server'
import { isPlatformOwner } from '@/lib/platform-owner'
import OwnerClient from './OwnerClient'

export const metadata: Metadata = { title: 'Herewoven owner' }
export const dynamic = 'force-dynamic'

/** Service keys and app directories, for the person who runs this Herewoven. For everyone else the page does not exist. */
export default async function OwnerPage() {
  const user = await getServerUser()
  if (!user) redirect('/login?redirect=/dashboard/settings/owner')
  if (!(await isPlatformOwner(user.id))) notFound()
  return <OwnerClient />
}
