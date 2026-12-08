// Session-generation (revocation) contract.
//
// A JWT stays cryptographically valid for its full 7 days, so signature and
// expiry alone cannot express "this session was revoked". `User.token_version`
// is the generation counter, bumped on password reset and password change.
//
// These tests pin the shared check that every authentication path now routes
// through. Previously only `authenticateRequest` consulted it, so a revoked
// cookie still authenticated `getServerUser()` (and therefore every route and
// page reading the session that way) and still walked through the /dashboard
// gate in middleware.

let mockPrisma: { user: { findUnique: jest.Mock } } | undefined


import { signToken } from '@/lib/auth'
import { getTokenVersion, isSessionCurrent, resolveSession, verifySessionToken } from '@/lib/session'

const USER_ID = 'user-1'
const SECRET = 'a'.repeat(32)

function tokenFor(tv?: number): string {
  return signToken({ userId: USER_ID, email: 'cam@example.com', tv })
}

beforeAll(() => {
  process.env.JWT_SECRET = SECRET
})

beforeEach(() => {
  mockPrisma = { user: { findUnique: jest.fn() } }
})

describe('getTokenVersion', () => {
})

describe('isSessionCurrent', () => {
})

describe('verifySessionToken', () => {
  it('returns null for a tampered token, without touching the database', async () => {
    expect(await verifySessionToken(tokenFor(1) + 'x')).toBeNull()
    expect(mockPrisma!.user.findUnique).not.toHaveBeenCalled()
  })
})

// D6 (#102): role and family_id are resolved from the database on every
// request, in the same lookup as the generation check. The claims baked into
// the JWT at sign-in are never authoritative.
describe('resolveSession / verifySessionToken — current role and family (D6)', () => {
  function tokenWithClaims(role: string, family_id: string | null, tv = 0): string {
    return signToken({ userId: USER_ID, email: 'cam@example.com', role, family_id, tv })
  }
})
