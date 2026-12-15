import type { Metadata } from 'next'
import { PRODUCT_BRAND } from '@/lib/brand'

export const metadata: Metadata = {
  title: 'Confirm your email',
  description: `Confirm your email to finish setting up ${PRODUCT_BRAND.name}.`,
  robots: { index: false, follow: true },
}

/** Gives the page its own title in search results and browser tabs; adds no UI. */
export default function VerifyEmailLayout({ children }: { children: React.ReactNode }) {
  return children
}
