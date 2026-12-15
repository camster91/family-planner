import { PRODUCT_BRAND } from '@/lib/brand'

const SITE_URL = 'https://herewoven.com/'

/**
 * Structured data for the landing page, for search engines: the site's name
 * (shown above the result) and what the app is. Public brand facts only; no
 * household data, prices or ratings.
 */
export const LANDING_STRUCTURED_DATA = [
  {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: PRODUCT_BRAND.name,
    url: SITE_URL,
  },
  {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: PRODUCT_BRAND.name,
    url: SITE_URL,
    description: PRODUCT_BRAND.description,
    applicationCategory: 'LifestyleApplication',
    operatingSystem: 'Web, Android',
    publisher: { '@type': 'Organization', name: 'Ashbi Design' },
  },
] as const

/** JSON for a `<script type="application/ld+json">`; `<` is escaped so it cannot close the element. */
export function landingStructuredDataJson(): string {
  return JSON.stringify(LANDING_STRUCTURED_DATA).replace(/</g, '\\u003c')
}
