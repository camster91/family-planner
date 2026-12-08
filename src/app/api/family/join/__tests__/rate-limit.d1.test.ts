// POST /api/family/join is rate limited three ways before the code is read or
// looked up: per account+IP (10/hour), per account whatever the IP (10/hour)
// and per IP whatever the account (30/hour). Brute-force math:
// createFamilyInviteCode in src/lib/family-invite.ts. Real sessions on the D1
// harness; the limiter is a counting fake with the real contract.

jest.mock('@/lib/rate-limit-db', () => ({ checkRateLimit: jest.fn() }))

import { routeRequest, setCloudflareTestEnv, snapshotRows, useD1 } from '@/__tests__/helpers/d1-harness'
import type { D1Store } from '@/lib/cloudflare/database'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { POST as join } from '../route'

const mockCheckRateLimit = checkRateLimit as jest.Mock

// A counting limiter with the real contract: the (max+1)th call in a window is refused.
let counts: Map<string, number>
function countingLimiter(key: string, max: number) {
  const n = (counts.get(key) ?? 0) + 1
  counts.set(key, n)
  return Promise.resolve(
    n > max ? { allowed: false, retryAfterMs: 1_800_000, remaining: 0 } : { allowed: true, retryAfterMs: 0, remaining: max - n }
  )
}

describe('join rate limits', () => {
  const d1 = useD1()

  function attempt(as: string, ip: string, inviteCode = 'zzzzzzzzzzzz') {
    return join(routeRequest('/api/family/join', { as, method: 'POST', body: { inviteCode }, headers: { 'x-forwarded-for': ip } }))
  }

  beforeEach(() => {
    counts = new Map()
    mockCheckRateLimit.mockReset()
    mockCheckRateLimit.mockImplementation(countingLimiter)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    d1.seed.household({
      id: 'family-A',
      invite_code: 'invitea1',
      members: [{ id: 'parent-a', role: 'parent' }, { id: 'teen-a', role: 'teen' }, { id: 'child-a', role: 'child' }],
    })
    d1.seed.household({ id: 'family-B', members: [{ id: 'parent-b', role: 'parent' }] })
    d1.seed.user({ id: 'loner', role: 'parent', family_id: null })
  })
  afterEach(() => jest.restoreAllMocks())

  it('one IP is refused after 30 attempts an hour even when it changes account', async () => {
    // Members of a household get 400 from join, but each attempt still counts.
    const accounts = ['loner', 'parent-a', 'teen-a', 'child-a']
    let sent = 0
    for (const as of accounts) {
      for (let i = 0; i < 8 && sent < 30; i++, sent++) {
        expect((await attempt(as, '203.0.113.77')).status).not.toBe(429)
      }
    }
    expect((await attempt('parent-b', '203.0.113.77')).status).toBe(429)
    // Another IP is unaffected.
    expect((await attempt('parent-b', '203.0.113.78')).status).not.toBe(429)
  })

  it('a refused attempt never reads the code or touches the household', async () => {
    mockCheckRateLimit.mockImplementation(async (key: string) =>
      key.startsWith('join-ip:') ? { allowed: false, retryAfterMs: 5000, remaining: 0 } : { allowed: true, retryAfterMs: 0, remaining: 5 }
    )
    // Record every statement the route prepares.
    const seen: string[] = []
    const record = (store: D1Store): D1Store =>
      ({ ...store, prepare: (sql: string) => (seen.push(sql), store.prepare(sql)) }) as unknown as D1Store
    const real = d1.db
    setCloudflareTestEnv({ DB: { ...record(real), withSession: () => record(real.withSession('first-primary') as unknown as D1Store) } })
    const before = snapshotRows(d1)

    const res = await attempt('loner', '203.0.113.9', 'invitea1')
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('5')
    expect(seen.some((sql) => /invite_code|FamilyInvite/.test(sql))).toBe(false)
    expect(d1.get('SELECT family_id FROM "User" WHERE id = ?', 'loner')).toEqual({ family_id: null })
    expect(snapshotRows(d1)).toEqual(before)
  })
})
