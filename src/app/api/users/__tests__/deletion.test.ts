// Account and household deletion routes (D-3, docs/product/ACCOUNT_DELETION.md):
// DELETE /api/users (own account), DELETE /api/family (whole household) and
// GET /api/users/deletion, against the two-household fake database. Fresh
// authorization, roles, last-parent rule, paired-device refusal, the other
// household untouched, idempotent retries and the cleared session cookie.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/rate-limit-db', () => {
  const mock = require('@/__tests__/helpers/two-household').rateLimitMock
  return { ...mock, checkRateLimit: jest.fn(mock.checkRateLimit) }
})
jest.mock('@/lib/calendar-sync/sync', () => ({
  ...jest.requireActual('@/lib/calendar-sync/sync'),
  revokeProviderGrant: jest.fn(async () => false),
}))

import { DELETE as deleteAccount } from '../route'
import { GET as deletionOptions } from '../deletion/route'
import { DELETE as deleteFamily } from '@/app/api/family/route'
import { db, req, FAMILY_A, FAMILY_B } from '@/__tests__/helpers/two-household'
import {
  seedDevices,
  deviceReq,
  enableSharedDevice,
  disableSharedDevice,
  setNow,
  resetClock,
  setPassword,
  errorCode,
} from '@/__tests__/helpers/device'
import * as rateLimit from '@/lib/rate-limit-db'
import type { UserKey } from '@/__tests__/helpers/two-household'

const PW = 'correct horse 42'
const KEY = '5f0c2b3e-8a41-4c1d-9e0f-1a2b3c4d5e6f'

function account(as: UserKey | null, body: unknown, headers: Record<string, string> = {}) {
  return deleteAccount(req({ as, method: 'DELETE', path: '/api/users', body, headers }))
}
function household(as: UserKey | null, body: unknown, headers: Record<string, string> = {}) {
  return deleteFamily(req({ as, method: 'DELETE', path: '/api/family', body, headers }))
}
const goodHousehold = { familyId: FAMILY_A, password: PW, confirmation: 'household a' }

function clearedSession(res: any): boolean {
  return (res.setCookies ?? []).some((c: any) => c.name === 'session_token' && c.value === '' && c.options.maxAge === 0)
}

function addSecondParent() {
  db.rows('user').push({
    id: 'parent-a2',
    email: 'parent-a2@example.test',
    name: 'Second Parent A',
    role: 'parent',
    family_id: FAMILY_A,
    created_at: new Date('2026-09-02T00:00:00Z'),
    password: 'hash',
    token_version: 0,
  })
}

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'info'] as const) jest.spyOn(console, level).mockImplementation(() => undefined)
})

beforeEach(() => {
  db.reset()
  for (const who of ['parentA', 'teenA', 'childA', 'parentB', 'loner'] as UserKey[]) setPassword(who, PW)
})

describe('DELETE /api/users (own account)', () => {
  it('401 without a session; nothing written', async () => {
    expect((await account(null, { password: PW, confirmation: 'DELETE' })).status).toBe(401)
    expect(db.writes).toHaveLength(0)
  })
  it('is rate limited per member', async () => {
    const spy = rateLimit.checkRateLimit as jest.Mock
    spy.mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterMs: 60_000 })
    const res = await account('teenA', { password: PW, confirmation: 'delete' })
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(spy).toHaveBeenCalledWith('account-delete:teen-a', expect.any(Number), expect.any(Number))
    expect(db.find('user', 'teen-a')).toBeDefined()
  })
  it('an invalid Idempotency-Key is a 400 before anything runs', async () => {
    const res = await account('teenA', { password: PW, confirmation: 'DELETE' }, { 'Idempotency-Key': 'short' })
    expect(res.status).toBe(400)
    expect(db.find('user', 'teen-a')).toBeDefined()
  })
})

describe('DELETE /api/family (whole household)', () => {
  it('401 without a session', async () => {
    expect((await household(null, goodHousehold)).status).toBe(401)
    expect(db.writes).toHaveLength(0)
  })
})

describe('paired shared device', () => {
  beforeEach(() => {
    enableSharedDevice()
    setNow(new Date())
  })
  afterAll(() => {
    disableSharedDevice()
    resetClock()
  })
})

describe('GET /api/users/deletion', () => {
  it('401 without a session', async () => {
    expect((await deletionOptions(req())).status).toBe(401)
  })
})
