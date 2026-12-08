// DELETE /api/lists/items/[id] and the deprecated DELETE /api/lists/items/delete
// (route inventory F-6, #289) on D1: two households, one shared helper, same
// answers. Also: the deprecation date (F-5) and the delete reconciliation read.
import { routeRequest, params, useD1 } from '@/__tests__/helpers/d1-harness'
import { snapshotRows } from '@/__tests__/helpers/d1-harness'
import { DELETE as deleteRest, GET as getDeleteStatus } from '../items/[id]/route'
import { DELETE as deleteLegacy } from '../items/delete/route'
import { DEPRECATED_SINCE_289 } from '@/lib/deprecation'

const FAM = 'idel-family'
const FAM2 = 'idel-family-2'
const PARENT = 'idel-parent'
const OTHER = 'idel-other'
const LIST = 'idel-list'
const LIST2 = 'idel-list-2'
const ITEM = 'idel-item-a'
const FOREIGN_ITEM = 'idel-item-b'

const rest = (as: string | null, id: string) =>
  deleteRest(routeRequest(`/api/lists/items/${id}`, { as, method: 'DELETE' }), params({ id }))
const legacy = (as: string | null, itemId: string) =>
  deleteLegacy(routeRequest('/api/lists/items/delete', { as, method: 'DELETE', query: { itemId } }))
const status = (as: string | null, id: string, listId: string) =>
  getDeleteStatus(
    routeRequest(`/api/lists/items/${id}`, { as, query: { listId, userId: as ?? PARENT, generation: '0' } }),
    params({ id }),
  )

describe('list item delete on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: PARENT, role: 'parent' }] })
    d1.seed.household({ id: FAM2, features: { lists: true }, members: [{ id: OTHER, role: 'parent' }] })
    d1.insert('List', [
      { id: LIST, family_id: FAM, name: 'Home groceries', type: 'grocery', created_by: PARENT },
      { id: LIST2, family_id: FAM2, name: 'FOREIGN groceries', type: 'grocery', created_by: OTHER },
    ])
    d1.insert('ListItem', [
      { id: ITEM, list_id: LIST, content: 'Home milk', added_by: PARENT },
      { id: FOREIGN_ITEM, list_id: LIST2, content: 'FOREIGN milk', added_by: OTHER },
    ])
  })

  describe('DELETE /api/lists/items/[id] — two households', () => {
    it('401 without a session, and writes nothing', async () => {
      const before = snapshotRows(d1)
      expect((await rest(null, ITEM)).status).toBe(401)
      expect(snapshotRows(d1)).toEqual(before)
    })

    it('never carries a Deprecation header', async () => {
      const res = await rest(PARENT, ITEM)
      expect(res.status).toBeLessThan(300)
      expect(res.headers.get('Deprecation')).toBeNull()
      expect(d1.count('ListItem', 'id = ?', ITEM)).toBe(0)
    })

    it('a foreign item answers like a missing one and stays', async () => {
      const before = snapshotRows(d1)
      expect((await rest(PARENT, FOREIGN_ITEM)).status).toBe(404)
      expect(snapshotRows(d1)).toEqual(before)
    })
  })

  describe('DELETE /api/lists/items/delete (deprecated, kept for installed Android builds)', () => {
    it('marks every response deprecated and links the REST route', async () => {
      const responses = [
        await legacy(null, ITEM),
        await legacy(PARENT, FOREIGN_ITEM),
        await legacy(PARENT, ITEM),
      ]
      expect(responses.map((r) => r.status)).toEqual([401, 404, responses[2].status])
      for (const res of responses) {
        expect(res.headers.get('Deprecation')).toBe(`@${DEPRECATED_SINCE_289}`)
        expect(res.headers.get('Link')).toMatch(/^<\/api\/lists\/items\/idel-item-[ab]>; rel="successor-version"$/)
        expect(res.headers.get('Sunset')).toBeNull()
      }
      // Only the caller's own item was deleted.
      expect(d1.count('ListItem', 'id = ?', ITEM)).toBe(0)
      expect(d1.count('ListItem', 'id = ?', FOREIGN_ITEM)).toBe(1)
    })
  })

  describe('GET /api/lists/items (deprecated read, F-5)', () => {
    it('the deprecation date is 2026-09-29 UTC', () => {
      expect(new Date(DEPRECATED_SINCE_289 * 1000).toISOString()).toBe('2026-09-29T00:00:00.000Z')
    })
  })

  describe('GET /api/lists/items/[id] — exact delete reconciliation', () => {
    it('requires the current household session', async () => {
      const before = snapshotRows(d1)
      const response = await status(null, ITEM, LIST)
      expect(response.status).toBe(401)
      expect(await response.text()).not.toContain('FOREIGN')
      expect(snapshotRows(d1)).toEqual(before)
    })
  })
})
