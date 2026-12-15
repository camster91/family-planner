import type { Metadata } from 'next'
import { NotFoundActions, NotFoundHomeLink } from './not-found-actions'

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
        <NotFoundHomeLink />
      </header>
      <main id="main-content" className="marketing-width py-16 sm:py-24">
        <p className="marketing-eyebrow">Page not found</p>
        <h1 className="font-serif text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
          We couldn’t find that page.
        </h1>
        <p className="mt-4 max-w-[38ch] text-lg text-muted-foreground">
          The link may be old or mistyped. Everything in your household is still where you left it.
        </p>
        <NotFoundActions />
      </main>
    </div>
  )
}
