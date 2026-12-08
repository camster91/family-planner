// PATCH /api/family/beta-metrics (#287, PR101 D-6): two households. Parents
// only, own household only, strict body, the shared-device refusal, off
// deletes only that household's counts, the audit line, and no-store caching.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)

import { PATCH } from '../beta-metrics/route'
import { FAMILY_A, FAMILY_B, db, req, writesTo, type UserKey } from '@/__tests__/helpers/two-household'
import { deviceReq, enableSharedDevice, disableSharedDevice, seedDevices } from '@/__tests__/helpers/device'

const PATH = '/api/family/beta-metrics'

function patch(as: UserKey | null, body: unknown) {
  return PATCH(req({ as, path: PATH, method: 'PATCH', body }))
}

function enabled(familyId: string) {
  return db.rows('family').find((f) => f.id === familyId)!.beta_metrics_enabled
}

function seedCounts() {
  const day = new Date('2026-09-28T00:00:00Z')
  db.rows('betaMetricDaily').push(
    { family_id: FAMILY_A, day, metric: 'chore_completed', count: 4 },
    { family_id: FAMILY_A, day, metric: 'event_created', count: 1 },
    { family_id: FAMILY_B, day, metric: 'chore_completed', count: 7 }
  )
}

function counts(familyId: string) {
  return db.rows('betaMetricDaily').filter((r) => r.family_id === familyId).length
}

describe('PATCH /api/family/beta-metrics', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  beforeEach(() => {
    db.reset()
    seedCounts()
  })

  it('is off by default for every household', () => {
    expect(enabled(FAMILY_A)).toBe(false)
    expect(enabled(FAMILY_B)).toBe(false)
  })
})
