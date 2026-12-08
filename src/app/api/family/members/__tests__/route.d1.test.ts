// GET /api/family/members on the D1 harness.

import { routeRequest, snapshotRows, useD1 } from '@/__tests__/helpers/d1-harness'
import { GET } from '../route'

describe('GET /api/family/members', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({ id: 'family-A', members: [{ id: 'parent-a', role: 'parent', name: 'Parent A' }] })
  })

  it('returns 401 without a current session', async () => {
    const before = snapshotRows(d1)
    const response = await GET(routeRequest('/api/family/members'))

    expect(response.status).toBe(401)
    expect(JSON.stringify(await response.json())).not.toContain('Parent A')
    expect(snapshotRows(d1)).toEqual(before)
  })

  it('a token whose generation was revoked is also 401', async () => {
    d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', 'parent-a')
    const response = await GET(routeRequest('/api/family/members', { as: 'parent-a', tokenVersion: 0 }))
    expect(response.status).toBe(401)
  })
})
