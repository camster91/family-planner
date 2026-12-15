import type { Metadata } from 'next'
import Link from 'next/link'
import { BrandMark } from '@/components/ui/brand-illustration'
import { PRODUCT_BRAND } from '@/lib/brand'

// Family-code links are personal, so they stay out of search results.
export const metadata: Metadata = {
  title: 'Join a household',
  description: `Join your family's ${PRODUCT_BRAND.name} household with a family code.`,
  robots: { index: false, follow: true },
}

/**
 * /join sits outside the auth frame, so it supplies its own main landmark and
 * the same brand header as the auth pages: the wordmark links home, so a
 * person who arrives without a code is never stuck on this page.
 */
export default function JoinLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="auth-brand-header">
        <Link href="/" aria-label={PRODUCT_BRAND.homeLabel} className="brand-wordmark min-h-[44px]">
          <BrandMark size={48} className="h-12 w-12" />
          <span>{PRODUCT_BRAND.wordmark}</span>
        </Link>
      </header>
      <main id="main-content" className="flex flex-1 flex-col">{children}</main>
    </div>
  )
}
