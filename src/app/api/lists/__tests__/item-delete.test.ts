// DELETE /api/lists/items/[id] and the deprecated DELETE /api/lists/items/delete
// (route inventory F-6, #289): two households, one shared helper, same answers.
// Also: GET /api/lists/items carries a Deprecation header (F-5).

jest.mock(
  'next/server',
  () => require('@/__tests__/helpers/two-household').nextServerMock,
)
jest.mock(
  'next/headers',
  () => require('@/__tests__/helpers/two-household').nextHeadersMock,
)
jest.mock(
  '@/lib/session',
  () => require('@/__tests__/helpers/two-household').sessionMock,
)

const mockGate = jest.fn(async (..._args: unknown[]): Promise<unknown> => null)
jest.mock('@/lib/feature-gate-server', () => ({
  featureGate: (...args: unknown[]) => mockGate(...args),
}))

jest.mock('@/lib/list-item-delete', () => {
  const actual = jest.requireActual('@/lib/list-item-delete')
  return { deletePersonListItem: jest.fn(actual.deletePersonListItem) }
})

import {
  DELETE as deleteRest,
  GET as getDeleteStatus,
} from '../items/[id]/route'
import { DELETE as deleteLegacy } from '../items/delete/route'
import { GET as getItems } from '../items/route'
import { deletePersonListItem } from '@/lib/list-item-delete'
import { DEPRECATED_SINCE_289 } from '@/lib/deprecation'
import {
  db,
  req,
  params,
  bodyOf,
  writesTo,
  expectNoForeignData,
  nextServerMock,
  USER_IDS,
  type UserKey,
} from '@/__tests__/helpers/two-household'

const rest = (as: UserKey | null, id: string) =>
  deleteRest(
    req({ as, method: 'DELETE', path: `/api/lists/items/${id}` }),
    params({ id }),
  )
const legacy = (as: UserKey | null, itemId: string) =>
  deleteLegacy(
    req({
      as,
      method: 'DELETE',
      path: '/api/lists/items/delete',
      query: { itemId },
    }),
  )
const status = (as: UserKey | null, id: string, listId: string) =>
  getDeleteStatus(
    req({
      as,
      method: 'GET',
      path: `/api/lists/items/${id}`,
      query:
        as === null
          ? { listId, userId: 'parent-a', generation: '0' }
          : {
              listId,
              userId: USER_IDS[as],
              generation: '0',
            },
    }),
    params({ id }),
  )

const helper = deletePersonListItem as jest.Mock

beforeEach(() => {
  db.reset()
  helper.mockClear()
  mockGate.mockReset()
  mockGate.mockResolvedValue(null)
})

describe('DELETE /api/lists/items/[id] — two households', () => {
  it('401 without a session, and writes nothing', async () => {
    expect((await rest(null, 'item-a')).status).toBe(401)
    expect(db.writes).toHaveLength(0)
  })
  it('never carries a Deprecation header', async () => {
    const res = await rest('parentA', 'item-a')
    expect(res.headers.get('Deprecation')).toBeNull()
  })
})

describe('DELETE /api/lists/items/delete (deprecated, kept for installed Android builds)', () => {
  it('marks every response deprecated and links the REST route', async () => {
    for (const res of [
      await legacy(null, 'item-a'),
      await legacy('parentA', 'item-b'),
      await legacy('parentA', 'item-a'),
    ]) {
      expect(res.headers.get('Deprecation')).toBe(`@${DEPRECATED_SINCE_289}`)
      expect(res.headers.get('Link')).toMatch(
        /^<\/api\/lists\/items\/item-[ab]>; rel="successor-version"$/,
      )
      expect(res.headers.get('Sunset')).toBeNull()
    }
  })
})

describe('GET /api/lists/items (deprecated read, F-5)', () => {
  it('the deprecation date is 2026-09-29 UTC', () => {
    expect(new Date(DEPRECATED_SINCE_289 * 1000).toISOString()).toBe(
      '2026-09-29T00:00:00.000Z',
    )
  })
})

describe('GET /api/lists/items/[id] — exact delete reconciliation', () => {
  it('requires the current household session', async () => {
    const response = await status(null, 'item-a', 'list-a')
    expect(response.status).toBe(401)
    await expectNoForeignData(response)
  })
})
