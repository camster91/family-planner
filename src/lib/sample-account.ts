import { NextResponse } from 'next/server'

/** The sample household for app-store reviewers (src/lib/sample-household.ts). */
export const SAMPLE_USER_ID = 'sample-reviewer'
export const SAMPLE_FAMILY_ID = 'sample-household'
/** `.invalid` can never receive mail (RFC 2606), so nothing sent to it reaches a person. */
export const SAMPLE_EMAIL_DOMAIN = 'review.invalid'
export const SAMPLE_EMAIL = `reviewer@${SAMPLE_EMAIL_DOMAIN}`

export function isReservedEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith('.invalid')
}

/**
 * Several reviewers may share the sample household, so none of them may lock
 * the others out or bring real people in. Null for every other account.
 */
export function refuseSampleAccount(userId: string): NextResponse | null {
  if (userId !== SAMPLE_USER_ID) return null
  return NextResponse.json({ error: 'The sample account can’t do this.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
}
