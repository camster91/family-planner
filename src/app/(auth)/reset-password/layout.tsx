import type { Metadata } from 'next'
import { PRODUCT_BRAND } from '@/lib/brand'

export const metadata: Metadata = {
  title: 'Choose a new password',
  description: `Choose a new ${PRODUCT_BRAND.name} password.`,
  robots: { index: false, follow: true },
}

/** Gives the page its own title in search results and browser tabs; adds no UI. */
export default function ResetPasswordLayout({ children }: { children: React.ReactNode }) {
  return children
}
