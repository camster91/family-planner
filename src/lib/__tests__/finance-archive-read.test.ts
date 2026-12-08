/** Source cases only; unrun. Real SQL/query-plan/lock/privacy acceptance remains open. */
import type { PrismaClient } from '@prisma/client'
import { archiveCursor, parseArchivePaging, FinanceArchiveReadError } from '../finance-archive-read'
jest.mock('../household-lock', () => ({ lockUser: jest.fn(async () => undefined), lockHousehold: jest.fn(async () => undefined) }))
const owner = { userId: 'parent-a', familyId: 'family-a', generation: 3 }
const savedFlag = process.env.FINANCE_ARCHIVE_REVIEW_ENABLED
beforeEach(() => { process.env.FINANCE_ARCHIVE_REVIEW_ENABLED = '1' })
afterEach(() => { if (savedFlag === undefined) delete process.env.FINANCE_ARCHIVE_REVIEW_ENABLED; else process.env.FINANCE_ARCHIVE_REVIEW_ENABLED = savedFlag })
function archiveQueries(query: jest.Mock, ...results: unknown[][]) {
  query.mockReset().mockResolvedValueOnce([{ family_id: owner.familyId, role: 'parent', token_version: 3 }])
    .mockResolvedValueOnce([{ features: { budget: true } }])
  for (const result of results) query.mockResolvedValueOnce(result)
  return query
}
function dbWith(change = {}) {
  const query = jest.fn().mockResolvedValueOnce([{ family_id: owner.familyId, role: 'parent', token_version: 3, ...change }])
    .mockResolvedValueOnce([{ features: { budget: true } }])
    .mockResolvedValueOnce([{ model: 'other', count: '3' }]).mockResolvedValueOnce([])
  const tx = { $queryRaw: query }
  const transaction = jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx))
  return { db: { $transaction: transaction } as unknown as Pick<PrismaClient, '$transaction'>, tx, query, transaction }
}
it('binds tie positions to the original household and filter without requiring a surviving pivot', () => {
  const row = { id: 'deleted-pivot', created_at: new Date('2026-10-25T12:00:00.000Z') }
  const cursor = archiveCursor(owner.familyId, 'bills', row)
  expect(parseArchivePaging(new URLSearchParams({ model: 'bills', cursor }), owner.familyId)).toEqual({ model: 'bills', cursor: { id: row.id, createdAt: row.created_at } })
  expect(() => parseArchivePaging(new URLSearchParams({ model: 'bills', cursor }), 'family-b')).toThrow(FinanceArchiveReadError)
  expect(() => parseArchivePaging(new URLSearchParams({ model: 'accounts', cursor }), owner.familyId)).toThrow(FinanceArchiveReadError)
  for (const query of ['model=bills&model=accounts', 'cursor=', 'model=future-model', 'limit=10000'])
    expect(() => parseArchivePaging(new URLSearchParams(query), owner.familyId)).toThrow(FinanceArchiveReadError)
})
