'use client'

import Link from 'next/link'
import { KeyRound } from 'lucide-react'
import SettingsIcon from './SettingsIcon'
import { usePlatformAdminText } from '@/i18n/platform-admin'

/** The way to ./owner for the person who runs this Herewoven. Nobody else is sent this link. */
export default function OwnerLink() {
  const text = usePlatformAdminText()
  return (
    <Link href="/dashboard/settings/owner" className="card flex min-h-[44px] items-center gap-3">
      <SettingsIcon icon={KeyRound} tone="blue" />
      <span className="min-w-0">
        <span className="block text-[17px] font-semibold text-foreground">{text('title')}</span>
        <span className="block text-sm text-muted-foreground">{text('linkDescription')}</span>
      </span>
    </Link>
  )
}
