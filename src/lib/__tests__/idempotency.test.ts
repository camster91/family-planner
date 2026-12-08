/**
 * Server idempotency helper (#162): replay, key reuse, cross-user and
 * cross-household isolation, in-progress duplicates, expiry and pruning.
 * Runs on the two-household fake Prisma, which enforces the (scope, key)
 * unique index like Postgres (P2002).
 */
jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)

import { db, fakePrisma } from '@/__tests__/helpers/two-household'
import {
  hashIdempotentRequest,
  IDEMPOTENCY_LOCK_TIMEOUT_MS,
  IDEMPOTENCY_MAX_BODY_CHARS,
  IDEMPOTENCY_TTL_MS,
  idempotencyRuntime,
  readIdempotencyKey,
  type EffectResult,
  type IdempotencyContext,
} from '../idempotency'
import { IDEMPOTENCY_REPLAYED_HEADER, isValidIdempotencyKey, newIdempotencyKey } from '../idempotency-key'

const KEY = '0b7f3c1e-2d4a-4f6b-9a8c-1e2f3a4b5c6d'
const T0 = new Date('2026-09-26T12:00:00Z')

const ctxA: IdempotencyContext = { scope: 'user:parent-a', familyId: 'family-A', userId: 'parent-a', action: 'test.set' }
const ctxB: IdempotencyContext = { scope: 'user:parent-b', familyId: 'family-B', userId: 'parent-b', action: 'test.set' }

let now = T0
let random = 0.99 // never prune unless a test says so
const realRuntime = { ...idempotencyRuntime }

beforeEach(() => {
  db.reset()
  now = T0
  random = 0.99
  idempotencyRuntime.now = () => now
  idempotencyRuntime.random = () => random
})

afterAll(() => {
  Object.assign(idempotencyRuntime, realRuntime)
})

function counter(result: EffectResult = { status: 200, body: { success: true, n: 1 } }) {
  const fn = jest.fn(async () => result)
  return fn
}

const records = () => db.rows('idempotencyRecord')

describe('idempotency key utility', () => {
  it('generates valid, distinct keys, with and without randomUUID', () => {
    const a = newIdempotencyKey()
    const b = newIdempotencyKey()
    expect(isValidIdempotencyKey(a)).toBe(true)
    expect(a).not.toBe(b)
    const fallback = newIdempotencyKey({ getRandomValues: (arr: any) => require('crypto').getRandomValues(arr) })
    expect(fallback).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('rejects malformed keys', () => {
    for (const bad of ['', 'short', 'x'.repeat(129), 'has space in the key 123', 'semi;colon-1234567890', 42, null]) {
      expect(isValidIdempotencyKey(bad)).toBe(false)
    }
  })

  it('reads the header: absent is fine, invalid is a 400', async () => {
    expect(readIdempotencyKey({ headers: new Headers() })).toEqual({ key: null, error: null })
    expect(readIdempotencyKey({ headers: new Headers({ 'Idempotency-Key': KEY }) }).key).toBe(KEY)
    const bad = readIdempotencyKey({ headers: new Headers({ 'Idempotency-Key': 'nope' }) })
    expect(bad.key).toBeNull()
    expect(bad.error?.status).toBe(400)
    expect((await bad.error!.json()).error.code).toBe('IDEMPOTENCY_KEY_INVALID')
  })

  it('hashes bodies independently of key order', () => {
    expect(hashIdempotentRequest('a', { x: 1, y: [1, { b: 2, a: 1 }] })).toBe(
      hashIdempotentRequest('a', { y: [1, { a: 1, b: 2 }], x: 1 })
    )
    expect(hashIdempotentRequest('a', { x: 1 })).not.toBe(hashIdempotentRequest('b', { x: 1 }))
    expect(hashIdempotentRequest('a', { x: 1 })).not.toBe(hashIdempotentRequest('a', { x: 2 }))
  })
})
