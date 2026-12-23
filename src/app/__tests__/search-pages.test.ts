/** @jest-environment jsdom */
import fs from 'fs'
import path from 'path'
import type { Metadata } from 'next'
import { PRODUCT_BRAND } from '@/lib/brand'
import { LANDING_STRUCTURED_DATA, landingStructuredDataJson } from '@/lib/landing-structured-data'
import { metadata as login } from '../(auth)/login/layout'
import { metadata as register } from '../(auth)/register/layout'
import { metadata as forgotPassword } from '../(auth)/forgot-password/layout'
import { metadata as resetPassword } from '../(auth)/reset-password/layout'
import { metadata as verifyEmail } from '../(auth)/verify-email/layout'
import { metadata as join } from '../join/layout'

jest.mock('@/components/ui/brand-illustration', () => ({ BrandMark: () => null }))

const publicFile = (name: string) => fs.readFileSync(path.join(__dirname, '../../../public', name), 'utf8')
const indexed = (m: Metadata) => !(m.robots && typeof m.robots === 'object' && m.robots.index === false)

it('gives each sign-in page its own title and description', () => {
  const pages = [login, register, forgotPassword, resetPassword, verifyEmail, join]
  const titles = pages.map(m => m.title)
  expect(new Set(titles).size).toBe(pages.length)
  for (const m of pages) {
    expect(typeof m.title).toBe('string')
    expect(m.description).toContain(PRODUCT_BRAND.name)
  }
  expect(register.title).toBe('Create your household')
  expect(login.title).toBe('Sign in')
})

it('keeps token and family-code pages out of search results but indexes sign-up and sign-in', () => {
  expect(indexed(login)).toBe(true)
  expect(indexed(register)).toBe(true)
  for (const m of [forgotPassword, resetPassword, verifyEmail, join]) expect(indexed(m)).toBe(false)
})

it('lists only public pages in the sitemap and keeps private app routes out of robots', () => {
  const urls = [...publicFile('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1])
  expect(urls).toEqual([
    'https://herewoven.com/',
    'https://herewoven.com/register',
    'https://herewoven.com/login',
    'https://herewoven.com/ai-apps',
    'https://herewoven.com/privacy',
    'https://herewoven.com/terms',
  ])
  const robots = publicFile('robots.txt')
  for (const route of ['/api/', '/dashboard', '/device/', '/handoff/']) expect(robots).toContain(`Disallow: ${route}\n`)
  expect(robots).toContain('Sitemap: https://herewoven.com/sitemap.xml')
})

it('describes the site and app in structured data with public brand facts only', () => {
  const json = JSON.stringify(LANDING_STRUCTURED_DATA)
  expect(LANDING_STRUCTURED_DATA.map(item => item['@type'])).toEqual(['WebSite', 'WebApplication'])
  expect(LANDING_STRUCTURED_DATA[0]).toMatchObject({ name: PRODUCT_BRAND.name, url: 'https://herewoven.com/' })
  // Match whole JSON keys: a bare "rating" would also match "operatingSystem".
  expect(json).not.toMatch(/"(offers|price|aggregateRating|ratingValue)"|family\.ashbi\.ca/i)
  expect(JSON.parse(landingStructuredDataJson())).toEqual(LANDING_STRUCTURED_DATA)
  expect(landingStructuredDataJson()).not.toContain('<')
})
