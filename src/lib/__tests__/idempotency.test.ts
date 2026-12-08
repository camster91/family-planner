/**
 * Server idempotency helper (#162), the parts that need no database: key
 * generation and validation, reading the header, and request hashing. Replay,
 * key reuse, isolation, in-progress duplicates, expiry and pruning run on the
 * real D1 receipts in src/lib/cloudflare/__tests__/idempotency.d1.test.ts.
 */
import { hashIdempotentRequest, readIdempotencyKey } from '../idempotency'
import { isValidIdempotencyKey, newIdempotencyKey } from '../idempotency-key'

const KEY = '0b7f3c1e-2d4a-4f6b-9a8c-1e2f3a4b5c6d'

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
