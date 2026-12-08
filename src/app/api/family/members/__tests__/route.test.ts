jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/supabase/server', () => ({ getServerUser: jest.fn() }))

import { GET } from '../route'
import { getServerUser } from '@/lib/supabase/server'
import { db, expectNoForeignData, req } from '@/__tests__/helpers/two-household'

const mockGetServerUser = getServerUser as jest.Mock

beforeEach(() => {
  db.reset()
  jest.clearAllMocks()
})

describe('GET /api/family/members', () => {
  it('returns 401 without a current session', async () => {
    mockGetServerUser.mockResolvedValue(null)

    const response = await GET(req({ as: null }))

    expect(response.status).toBe(401)
    expect(db.writes).toHaveLength(0)
  })
})
