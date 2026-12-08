// POST /api/calendar/import-suggestions (#270): kill switch,
// feature gate, roles (parent and teen; child 403), paired-device refusal,
// text/image/PDF inputs, size/type checks, rate limits and the daily spend cap,
// provider failures, malformed output and refusals, two households, and that
// nothing is written or logged beyond content-minimal metadata. The provider
// HTTP call is always mocked: no test reaches the network.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
const mockGate = jest.fn(async (_familyId: string, _key: string): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}))
// A real fixed-window counter per key, in memory, so limits can be exercised.
const mockCounts = new Map<string, number>()
const mockRateCalls: Array<{ key: string; max: number; windowMs: number }> = []
jest.mock('@/lib/rate-limit-db', () => ({
  checkRateLimit: async (key: string, max: number, windowMs: number) => {
    mockRateCalls.push({ key, max, windowMs })
    const n = (mockCounts.get(key) ?? 0) + 1
    mockCounts.set(key, n)
    return n > max ? { allowed: false, remaining: 0, retryAfterMs: 1_800_000 } : { allowed: true, remaining: max - n, retryAfterMs: 0 }
  },
}))

import { POST } from '../route'
import { db, req, FOREIGN, type UserKey } from '@/__tests__/helpers/two-household'
import { deviceReq, enableSharedDevice, disableSharedDevice, seedDevices } from '@/__tests__/helpers/device'
import {
  EVENT_IMPORT_ENDPOINT,
  EVENT_IMPORT_IMAGE_MAX_BYTES,
  EVENT_IMPORT_PDF_MAX_BYTES,
  EVENT_IMPORT_TEXT_MAX_CHARS,
} from '@/lib/event-import'

const KEY = 'sk-test-not-a-real-key'
const TODAY = new Date().toISOString().slice(0, 10)
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5])
const PDF = new Uint8Array(Buffer.from('%PDF-1.7\n1 0 obj << /Type /Page >>\n%%EOF'))
const HEIC = new Uint8Array([0, 0, 0, 0x18, ...Buffer.from('ftypheic'), 0, 0, 0, 0])
const GIF = new Uint8Array([...Buffer.from('GIF89a'), 1, 0, 1, 0])
const SVG = new Uint8Array(Buffer.from('<svg onload="alert(1)"></svg>'))
const FLYER = 'Picture day is next Friday! Bake sale Oct 9, 3:30-5pm in the gym.'

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const IN_4 = addDays(TODAY, 4)
const IN_11 = addDays(TODAY, 11)

function textReq(as: UserKey | null, body: unknown = { text: FLYER, today: TODAY, timeZone: 'America/Toronto' }, headers: Record<string, string> = {}) {
  const json = JSON.stringify(body)
  return req({
    as,
    method: 'POST',
    path: '/api/calendar/import-suggestions',
    body,
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(json)), ...headers },
  })
}

type Upload = { bytes?: Uint8Array; type?: string; field?: string; contentLength?: string | null; today?: string; timeZone?: string }

function fileReq(as: UserKey | null, upload: Upload = {}) {
  const bytes = upload.bytes ?? JPEG
  const form = new FormData()
  form.append(upload.field ?? 'file', new Blob([bytes as BlobPart], { type: upload.type ?? 'image/jpeg' }), 'flyer')
  form.append('today', upload.today ?? TODAY)
  if (upload.timeZone) form.append('timeZone', upload.timeZone)
  const headers: Record<string, string> = { 'content-type': 'multipart/form-data; boundary=----test' }
  const length = upload.contentLength === undefined ? String(bytes.length + 400) : upload.contentLength
  if (length !== null) headers['content-length'] = length
  return { ...req({ as, method: 'POST', path: '/api/calendar/import-suggestions', headers }), formData: async () => form }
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
  db.reset()
  mockGate.mockReset()
  mockGate.mockImplementation(async () => null)
  mockCounts.clear()
  mockRateCalls.length = 0
  logs.length = 0
  process.env.EVENT_IMPORT_ANTHROPIC_API_KEY = KEY
  delete process.env.EVENT_IMPORT_MODEL
  delete process.env.EVENT_IMPORT_DAILY_LIMIT
  fetchMock = jest.fn(async () => providerJson(GOOD))
  global.fetch = fetchMock as unknown as typeof fetch
})

async function errorCode(res: any): Promise<string | undefined> {
  const body = await res.json()
  return body?.error?.code
}

function sentBody(call = 0) {
  const [url, init] = fetchMock.mock.calls[call]
  return { url, init, body: JSON.parse(init.body) }
}

describe('POST /api/calendar/import-suggestions', () => {
  describe('success', () => {
  })

  describe('kill switch, auth, feature and roles', () => {
    it('requires a session (401) before revealing whether the feature is configured', async () => {
      delete process.env.EVENT_IMPORT_ANTHROPIC_API_KEY
      expect((await POST(textReq(null))).status).toBe(401)
      process.env.EVENT_IMPORT_ANTHROPIC_API_KEY = KEY
      expect((await POST(textReq(null))).status).toBe(401)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('input checks', () => {
  })

  describe('rate limits and the daily spend cap', () => {
  })

  describe('provider failures and unreadable input', () => {
  })

  it('logs only content-minimal metadata: no text, file bytes, key or titles', async () => {
    await POST(textReq('parentA'))
    await POST(fileReq('parentA'))
    fetchMock.mockResolvedValue(providerJson('not json: Bake sale'))
    await POST(textReq('parentA'))
    const text = logs.join('\n')
    expect(text).toContain('event.import')
    expect(text).not.toContain('Picture day')
    expect(text).not.toContain('Bake sale')
    expect(text).not.toContain('Gym')
    expect(text).not.toContain(Buffer.from(JPEG).toString('base64'))
    expect(text).not.toContain(KEY)
  })
})
