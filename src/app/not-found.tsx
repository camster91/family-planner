import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { BrandMark } from '@/components/ui/brand-illustration'
import { PRODUCT_BRAND } from '@/lib/brand'

export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false, follow: false },
}

/**
 * Branded 404. Replaces Next's bare default so a mistyped or old link still
 * leads somewhere: home for visitors, the household for signed-in people
 * (/dashboard sends signed-out people to sign in).
 */
export default function NotFound() {
  return (
    <div className="marketing-page">
      <header className="marketing-header marketing-width">
        <Link href="/" aria-label={PRODUCT_BRAND.homeLabel} className="brand-wordmark">
          <BrandMark size={48} className="h-12 w-12" />
          <span>{PRODUCT_BRAND.wordmark}</span>
        </Link>
      </header>
      <main id="main-content" className="marketing-width py-16 sm:py-24">
        <p className="marketing-eyebrow">Page not found</p>
        <h1 className="font-serif text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
          We couldn’t find that page.
        </h1>
        <p className="mt-4 max-w-[38ch] text-lg text-muted-foreground">
          The link may be old or mistyped. Everything in your household is still where you left it.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-4">
          <Link href="/" className="btn-primary inline-flex min-h-[44px] items-center gap-2 px-5">
            Go to the home page
            <ArrowRight className="h-5 w-5" aria-hidden="true" />
          </Link>
          <Link href="/dashboard" className="btn-plain inline-flex min-h-[44px] items-center">
            Open my household
          </Link>
        </div>
      </main>
    </div>
  )
}
