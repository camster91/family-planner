import { z } from 'zod'
import { FINANCE_ARCHIVE_PROTOCOL, financeArchiveModel, type FinanceArchiveModel } from '@/lib/finance-archive-contract'
export const financeArchiveReviewEnabled = () => process.env.FINANCE_ARCHIVE_REVIEW_ENABLED === '1'
const position = z.tuple([z.literal(FINANCE_ARCHIVE_PROTOCOL), z.string().min(1).max(128), financeArchiveModel.nullable(), z.string().datetime(), z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)])
export type ArchivePaging = { model: FinanceArchiveModel | null; cursor: { createdAt: Date; id: string } | null }
export class FinanceArchiveReadError extends Error {
  constructor(public readonly code: 'UNAVAILABLE' | 'OWNER_CHANGED' | 'INVALID_PAGE' | 'RECORD_UNAVAILABLE') { super('Archive review is unavailable'); this.name = 'FinanceArchiveReadError' }
}
export function parseArchivePaging(params: URLSearchParams, familyId: string): ArchivePaging {
  if ([...params.keys()].some(key => !['model', 'cursor'].includes(key)) || ['model', 'cursor'].some(key => params.getAll(key).length > 1)) throw new FinanceArchiveReadError('INVALID_PAGE')
  const rawModel = params.get('model')
  const parsed = rawModel === null ? null : financeArchiveModel.safeParse(rawModel)
  if (parsed && !parsed.success) throw new FinanceArchiveReadError('INVALID_PAGE')
  const model = parsed?.success ? parsed.data : null
  const cursor = params.get('cursor')
  if (cursor === null) return { model, cursor: null }
  try {
    if (!/^[A-Za-z0-9_-]{1,1024}$/.test(cursor)) throw new Error()
    const bytes = Buffer.from(cursor, 'base64url')
    if (bytes.toString('base64url') !== cursor) throw new Error()
    const tuple = position.parse(JSON.parse(bytes.toString('utf8')))
    const createdAt = new Date(tuple[3])
    if (tuple[1] !== familyId || tuple[2] !== model || createdAt.toISOString() !== tuple[3]) throw new Error()
    return { model, cursor: { createdAt, id: tuple[4] } }
  } catch { throw new FinanceArchiveReadError('INVALID_PAGE') }
}
export function archiveCursor(familyId: string, model: FinanceArchiveModel | null, row: { created_at: Date; id: string }) {
  return Buffer.from(JSON.stringify(position.parse([FINANCE_ARCHIVE_PROTOCOL, familyId, model, row.created_at.toISOString(), row.id])), 'utf8').toString('base64url')
}
