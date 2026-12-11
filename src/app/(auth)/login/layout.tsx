import type { Metadata } from 'next'
import { PRODUCT_BRAND } from '@/lib/brand'

export const metadata: Metadata = {
  title: 'Sign in',
  description: `Sign in to your ${PRODUCT_BRAND.name} household.`,
}

/** Gives the page its own title in search results and browser tabs; adds no UI. */
export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children
}
