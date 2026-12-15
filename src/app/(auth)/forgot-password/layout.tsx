import type { Metadata } from 'next'
import { PRODUCT_BRAND } from '@/lib/brand'

export const metadata: Metadata = {
  title: 'Reset your password',
  description: `Get a link to choose a new ${PRODUCT_BRAND.name} password.`,
  robots: { index: false, follow: true },
}

/** Gives the page its own title in search results and browser tabs; adds no UI. */
export default function ForgotPasswordLayout({ children }: { children: React.ReactNode }) {
  return children
}
