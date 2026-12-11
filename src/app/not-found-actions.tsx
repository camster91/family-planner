'use client'

import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { BrandMark } from '@/components/ui/brand-illustration'
import { PRODUCT_BRAND } from '@/lib/brand'

/*
 * The 404 page's links live in this client module on purpose. The root
 * not-found boundary renders under every route, so anything it imports is
 * part of every page's client manifest. Importing next/link straight into
 * app/not-found.tsx made every page load app/(auth)/layout-*.js (the chunk
 * webpack picked for next/link), which the initial JavaScript budget rejects.
 */

/** Wordmark linking home, for the 404 header. */
export function NotFoundHomeLink() {
  return (
    <Link href="/" aria-label={PRODUCT_BRAND.homeLabel} className="brand-wordmark">
      <BrandMark size={48} className="h-12 w-12" />
      <span>{PRODUCT_BRAND.wordmark}</span>
    </Link>
  )
}

/** The 404 page's two ways on. */
export function NotFoundActions() {
  return (
    <div className="mt-8 flex flex-wrap items-center gap-4">
      <Link href="/" className="btn-primary inline-flex min-h-[44px] items-center gap-2 px-5">
        Go to the home page
        <ArrowRight className="h-5 w-5" aria-hidden="true" />
      </Link>
      <Link href="/dashboard" className="btn-plain inline-flex min-h-[44px] items-center">
        Open my household
      </Link>
    </div>
  )
}
