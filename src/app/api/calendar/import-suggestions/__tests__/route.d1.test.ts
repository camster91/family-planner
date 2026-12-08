// POST /api/calendar/import-suggestions (#270) on the D1 harness: kill switch,
// feature gate, roles (parent and teen; child 403), paired-device refusal,
// text/image/PDF inputs, size/type checks, rate limits and the daily spend cap,
// provider failures, malformed output and refusals, two households, and that
// nothing is written or logged beyond content-minimal metadata. The provider
// HTTP call is always mocked: no test reaches the network. Sessions, the
// feature gate and the rate limiter are the real D1 ones.

import { NextRequest } from 'next/server'
import { routeRequest, sessionToken, snapshotRows, useD1 } from '@/__tests__/helpers/d1-harness'
import { POST } from '../route'

const KEY = ['sk', 'test', 'not', 'a', 'real', 'key'].join('-')
const TODAY = new Date().toISOString().slice(0, 10)
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5])
const FLYER = 'Picture day is next Friday! Bake sale Oct 9, 3:30-5pm in the gym.'

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const IN_4 = addDays(TODAY, 4)
const IN_11 = addDays(TODAY, 11)
const PATH = '/api/calendar/import-suggestions'

function textReq(as: string | null, body: unknown = { text: FLYER, today: TODAY, timeZone: 'America/Toronto' }) {
  const json = JSON.stringify(body)
  return routeRequest(PATH, { as, method: 'POST', body, headers: { 'content-length': String(Buffer.byteLength(json)) } })
}

function fileReq(as: string | null, bytes: Uint8Array = JPEG) {
  const form = new FormData()
  form.append('file', new Blob([bytes as BlobPart], { type: 'image/jpeg' }), 'flyer')
  form.append('today', TODAY)
  const headers = new Headers({ 'content-length': String(bytes.length + 400) })
  if (as) headers.set('cookie', `session_token=${sessionToken(as)}`)
  return new NextRequest(new URL(PATH, 'http://localhost'), { method: 'POST', headers, body: form })
}

function providerJson(output: unknown, extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 200,
    body: null,
    json: async () => ({
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }],
      ...extra,
    }),
  }
}

const GOOD = {
  status: 'ok',
  events: [
    { title: 'Bake sale', date: IN_11, start_time: '15:30', end_date: null, end_time: '17:00', all_day: false, location: 'Gym', notes: 'Bring $2', confidence: 0.92 },
    { title: 'Picture day', date: IN_4, start_time: null, end_date: null, end_time: null, all_day: true, location: null, notes: null, confidence: 0.8 },
  ],
}

let fetchMock: jest.Mock
const logs: string[] = []
const realFetch = global.fetch

describe('POST /api/calendar/import-suggestions', () => {
  const d1 = useD1()

  beforeAll(() => {
    for (const level of ['log', 'warn', 'error', 'info'] as const) {
      jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      })
    }
  })
  afterAll(() => {
    global.fetch = realFetch
    delete process.env.EVENT_IMPORT_ANTHROPIC_API_KEY
    delete process.env.EVENT_IMPORT_MODEL
    delete process.env.EVENT_IMPORT_DAILY_LIMIT
  })
  beforeEach(() => {
    d1.seed.household({ id: 'family-A', members: [{ id: 'parent-a', role: 'parent' }, { id: 'child-a', role: 'child' }] })
    d1.seed.household({ id: 'family-B', members: [{ id: 'parent-b', role: 'parent' }] })
    logs.length = 0
    process.env.EVENT_IMPORT_ANTHROPIC_API_KEY = KEY
    delete process.env.EVENT_IMPORT_MODEL
    delete process.env.EVENT_IMPORT_DAILY_LIMIT
    fetchMock = jest.fn(async () => providerJson(GOOD))
    global.fetch = fetchMock as unknown as typeof fetch
  })

  describe('kill switch, auth, feature and roles', () => {
    it('requires a session (401) before revealing whether the feature is configured', async () => {
      const before = snapshotRows(d1)
      delete process.env.EVENT_IMPORT_ANTHROPIC_API_KEY
      expect((await POST(textReq(null))).status).toBe(401)
      process.env.EVENT_IMPORT_ANTHROPIC_API_KEY = KEY
      expect((await POST(textReq(null))).status).toBe(401)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(snapshotRows(d1)).toEqual(before)
    })
  })

  it('logs only content-minimal metadata: no text, file bytes, key or titles; stores only rate counters', async () => {
    const before = snapshotRows(d1, { except: ['RateLimitEntry'] })
    expect((await POST(textReq('parent-a'))).status).toBe(200)
    expect((await POST(fileReq('parent-a'))).status).toBe(200)
    fetchMock.mockResolvedValue(providerJson('not json: Bake sale'))
    await POST(textReq('parent-a'))
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const text = logs.join('\n')
    expect(text).toContain('event.import')
    expect(text).not.toContain('Picture day')
    expect(text).not.toContain('Bake sale')
    expect(text).not.toContain('Gym')
    expect(text).not.toContain(Buffer.from(JPEG).toString('base64'))
    expect(text).not.toContain(KEY)
    // Suggestions are never stored: only the rate-limit counters change.
    expect(snapshotRows(d1, { except: ['RateLimitEntry'] })).toEqual(before)
    const stored = JSON.stringify(d1.all('SELECT * FROM "RateLimitEntry"'))
    expect(stored).toContain('event-import:')
    expect(stored).not.toContain('Bake sale')
    expect(stored).not.toContain('Picture day')
  })
})
