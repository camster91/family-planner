// Email confirm step (O-24), on the D1 harness. Mail scanners open every link
// in an email, and GET /api/auth/verify-email used to consume the token, so
// the person's own click then said "expired or already used". Now:
//   * GET never consumes; it forwards old links to the /verify-email page.
//   * POST { token } consumes it once; a repeat says "already verified".
//   * POST is rate limited per client address.

import { routeRequest, snapshotRows, useD1 } from '@/__tests__/helpers/d1-harness'
import { hashToken } from '@/lib/tokens'
import { GET } from '../verify-email/route'

const TOKEN = 'a'.repeat(64)
const USER = 'parent-a'

describe('GET /api/auth/verify-email (links in already-sent emails)', () => {
  const d1 = useD1()

  function seedUnverified(token = TOKEN, expires = new Date(Date.now() + 60 * 60 * 1000)) {
    d1.seed.household({ id: 'family-A', members: [{ id: USER, role: 'parent' }] })
    d1.run('UPDATE "User" SET email_verified = 0, verify_token = ?, verify_token_expires = ? WHERE id = ?', hashToken(token), expires, USER)
  }
  const user = () =>
    d1.get<{ email_verified: number; verify_token: string | null; verify_token_expires: number | null }>(
      'SELECT email_verified, verify_token, verify_token_expires FROM "User" WHERE id = ?',
      USER,
    )!

  it('forwards to the confirm page without consuming the token', async () => {
    seedUnverified()
    const before = snapshotRows(d1)
    const res = await GET(routeRequest('/api/auth/verify-email', { query: { token: TOKEN } }))
    expect(res.status).toBe(307)
    const location = new URL(res.headers.get('location')!)
    expect(location.pathname).toBe('/verify-email')
    expect(location.searchParams.get('token')).toBe(TOKEN)
    expect(user().email_verified).toBe(0)
    expect(user().verify_token).toBe(hashToken(TOKEN))
    expect(typeof user().verify_token_expires).toBe('number')
    expect(snapshotRows(d1)).toEqual(before)
  })

  it('a link without a token goes to sign-in with missing_token', async () => {
    const res = await GET(routeRequest('/api/auth/verify-email'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toContain('/login?error=missing_token')
  })
})
