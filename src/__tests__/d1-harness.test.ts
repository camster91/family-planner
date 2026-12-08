// Proves the shared D1 harness: real migrations, D1 statement semantics,
// batch atomicity, the generated Prisma D1 read client (`raw()`), and the
// request-context binding routes reach through getD1Database().
import { createSqliteD1, useD1 } from '@/__tests__/helpers/d1-harness'
import { getD1Database } from '@/lib/cloudflare/database'
import { withD1ReadClient } from '@/lib/cloudflare/read-client'

describe('createSqliteD1', () => {
  it('runs the reviewed migrations and binds ?N parameters', async () => {
    const d1 = createSqliteD1()
    d1.insert('Family', { id: 'f1', name: 'One', invite_code: 'c1' })
    const row = await d1.db.prepare('SELECT id, name FROM "Family" WHERE id = ?1').bind('f1').first()
    expect(row).toEqual({ id: 'f1', name: 'One' })
    expect(await d1.db.prepare('SELECT id FROM "Family" WHERE id = ?1').bind('missing').first()).toBeNull()
  })

  it('refuses values D1 refuses', async () => {
    const d1 = createSqliteD1()
    await expect(d1.db.prepare('SELECT ?1 AS v').bind(undefined as never).first()).rejects.toThrow(/D1_TYPE_ERROR/)
    await expect(d1.db.prepare('SELECT ?1 AS v').bind(new Date() as never).first()).rejects.toThrow(/D1_TYPE_ERROR/)
  })

  it('rolls a whole batch back when one statement fails', async () => {
    const d1 = createSqliteD1()
    const insert = (id: string, code: string) =>
      d1.db.prepare('INSERT INTO "Family" (id, name, invite_code) VALUES (?1, ?2, ?3)').bind(id, id, code)
    await expect(d1.db.batch([insert('a', 'same'), insert('b', 'same')])).rejects.toThrow(/D1_ERROR: UNIQUE constraint failed/)
    expect(d1.count('Family')).toBe(0)
    const [first] = await d1.db.batch([insert('a', 'x'), insert('b', 'y')])
    expect(first.meta.changes).toBe(1)
    expect(d1.count('Family')).toBe(2)
  })

  it('serves the generated Prisma D1 read client (raw rows + column names)', async () => {
    const d1 = createSqliteD1()
    d1.insert('Family', { id: 'f1', name: 'One', invite_code: 'c1', features: { anniversaries: true } })
    d1.insert('User', { id: 'u1', email: 'u1@example.test', name: 'U', family_id: 'f1', role: 'teen', token_version: 2, created_at: new Date('2026-01-02T03:04:05Z') })
    const result = await withD1ReadClient(
      async (db) => ({
        user: await db.user.findUnique({ where: { id: 'u1' }, select: { role: true, token_version: true, family_id: true, created_at: true, email_verified: true } }),
        count: await db.user.count({ where: { family_id: 'f1' } }),
        none: await db.user.findFirst({ where: { id: 'nobody' } }),
      }),
      d1.db as never,
    )
    expect(result.user).toEqual({ role: 'teen', token_version: 2, family_id: 'f1', created_at: new Date('2026-01-02T03:04:05Z'), email_verified: false })
    expect(result.count).toBe(1)
    expect(result.none).toBeNull()
  })
})

describe('useD1', () => {
  const d1 = useD1()

  it('installs the database as the request-context binding', async () => {
    expect(process.env.HEREWOVEN_STORAGE).toBe('d1')
    d1.seed.household({ id: 'fam', members: [{ id: 'p', role: 'parent' }, { id: 'k', role: 'child' }] })
    const db = await getD1Database()
    const { results } = await db.prepare('SELECT id, role FROM "User" WHERE family_id = ?1 ORDER BY id').bind('fam').all()
    expect(results).toEqual([{ id: 'k', role: 'child' }, { id: 'p', role: 'parent' }])
  })

  it('gives every test a fresh database', () => {
    expect(d1.count('User')).toBe(0)
  })
})
