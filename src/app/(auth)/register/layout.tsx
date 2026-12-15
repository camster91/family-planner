import type { Metadata } from 'next'
import { PRODUCT_BRAND } from '@/lib/brand'

export const metadata: Metadata = {
  title: 'Create your household',
  description: `Create your ${PRODUCT_BRAND.name} household: one shared place for your calendar, chores, lists and meals.`,
}

/** Gives the page its own title in search results and browser tabs; adds no UI. */
export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return children
}
