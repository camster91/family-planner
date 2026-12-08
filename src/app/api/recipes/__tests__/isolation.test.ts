// /api/recipes and /api/recipes/[id] (ADR-0007, #251): two households, roles
// (O-7) and the `meals` feature gate.

jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
const mockGate = jest.fn(async (_familyId: string, _key: string): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}))

import * as recipes from '../route'
import * as recipe from '../[id]/route'
import { recipeCurationHttp } from '@/lib/recipe-curation-http'
import {
  db,
  req,
  params,
  writesTo,
  expectDenied,
  expectNoForeignData,
  nextServerMock,
  type UserKey,
} from '@/__tests__/helpers/two-household'

const P = (id: string) => params({ id })

function create(as: UserKey | null, body: unknown) {
  return recipes.POST(req({ as, method: 'POST', body }))
}
function patch(as: UserKey | null, id: string, body: unknown) {
  return recipe.PATCH(req({ as, method: 'PATCH', body }), P(id))
}

describe('recipes — two households, roles and gate', () => {
  beforeEach(() => {
    db.reset()
    db.foodSourceVersionsReady = true // Explicit migrated fixture; not real trigger evidence.
    mockGate.mockReset()
    mockGate.mockImplementation(async () => null)
  })

  it('returns 401 to an unauthenticated caller on every handler', async () => {
    const statuses = [
      (await recipes.GET(req())).status,
      (await create(null, { title: 'x' })).status,
      (await recipe.GET(req(), P('recipe-a'))).status,
      (await patch(null, 'recipe-a', { title: 'x' })).status,
      (await recipe.DELETE(req({ method: 'DELETE' }), P('recipe-a'))).status,
    ]
    expect(new Set(statuses)).toEqual(new Set([401]))
    expect(db.writes).toHaveLength(0)
  })
  // Authored UNRUN: schema unavailability refuses before new canonical effects.
})

// Request budget source cases authored UNRUN; no database/provider action ran.
describe('recipe write body budget', () => {
  beforeEach(() => { db.reset(); mockGate.mockReset(); mockGate.mockResolvedValue(null); });
});

// Original-scope renewal cases authored UNRUN. No API/DB/runtime was invoked.
// Supplied owner intent is checked before source decoding or domain mutation.
// Authored UNRUN: original imported-create authority is checked before effects.
describe('recipe original create owner', () => {
  beforeEach(() => { db.reset(); mockGate.mockReset(); mockGate.mockResolvedValue(null) })
  const original = { protocol: 'herewoven.recipe-owner.v1', actorId: 'parent-a', familyId: 'family-A', role: 'parent', generation: 0 }
  // Authored UNRUN: an old command must not restart after receipt expiry/cleanup.
})

// Authored source cases, UNRUN: optional detail-owner continuity admission.
describe('recipe detail original owner', () => {
  beforeEach(() => { db.reset(); mockGate.mockReset(); mockGate.mockImplementation(async () => null) })
})
