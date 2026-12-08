// #161: the routes that adopted the error envelope (`src/lib/api-error.ts`)
// return a stable `code` and the request id on errors, keep their success
// bodies and status codes, and log failures without message, query or body.
//
// Real routes on the D1 harness; a failure is injected into the D1 statements
// the route runs, carrying private-looking text that must never be logged.

import { GET as auditGET } from '@/app/api/audit/route'
import { GET as searchGET } from '@/app/api/search/route'
import { GET as prefsGET } from '@/app/api/users/preferences/route'
import { failStatements, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { isValidRequestId } from '@/lib/request-id'

const FAMILY = 'family-A'
const PARENT = 'parent-a'
const INBOUND_ID = 'support-case-0001'
// Private-looking content that must never reach a log line.
const SECRET_MESSAGE = 'Casey Fixture-A lives at 12 Elm Street, token=abc123'

function privateError(): Error {
  return Object.assign(new Error(`D1_ERROR: ${SECRET_MESSAGE}`), { name: 'Error', code: 'SQLITE_BUSY' })
}

let errorSpy: jest.SpyInstance
function logged(): string {
  return errorSpy.mock.calls.map((args) => args.map((a: unknown) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')).join('\n')
}

describe('error envelope adoption on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY,
      features: { meals: true, notes: true, inventory: true },
      members: [{ id: PARENT, role: 'parent', name: 'Parent A' }, { id: 'child-a', role: 'child', name: 'Casey Fixture-A' }],
    })
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('GET /api/search', () => {
    it('generates a request id when none was forwarded', async () => {
      const res = await searchGET(routeRequest('/api/search', { as: PARENT, query: { q: 'x' } }))
      const body = await res.json()
      expect(isValidRequestId(body.requestId)).toBe(true)
      expect(res.headers.get('X-Request-Id')).toBe(body.requestId)
    })
  })

  describe('GET /api/audit', () => {
    it('500 INTERNAL_ERROR without leaking the exception', async () => {
      const injected = failStatements(d1, /"AuditLog"/, { error: privateError })
      const res = await auditGET(routeRequest('/api/audit', { as: PARENT, headers: { 'x-request-id': INBOUND_ID } }))
      expect(injected.fired()).toBeGreaterThan(0)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body).toEqual({ error: 'Could not load recent changes', code: 'INTERNAL_ERROR', requestId: INBOUND_ID })
      expect(JSON.stringify(body)).not.toContain('Elm')
      expect(logged()).not.toContain('Elm')
      expect(logged()).toContain('GET /api/audit')
    })
  })

  describe('/api/users/preferences (nested envelope)', () => {
    it('500 INTERNAL_ERROR logs without the exception message', async () => {
      const injected = failStatements(d1, /notify_chores/, { error: privateError })
      const res = await prefsGET(routeRequest('/api/users/preferences', { as: PARENT, headers: { 'x-request-id': INBOUND_ID } }))
      expect(injected.fired()).toBeGreaterThan(0)
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: INBOUND_ID } })
      expect(logged()).toContain('GET /api/users/preferences')
      expect(logged()).not.toContain('Casey')
    })
  })
})
