// Recipe source identity and household curation on D1 (ported from the
// PostgreSQL recipe-curation.integration.test.ts, retire-postgres step 3):
// the D1 twins createD1Recipe / mutateD1Curation / mutateD1Collection.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { createD1Recipe, mutateD1Collection, mutateD1Curation } from '../recipe-library'

const family = 'fx-recipe-curation-family'
const other = 'fx-recipe-curation-other'
const user = 'fx-recipe-curation-parent'
const actor = { familyId: family, userId: user, role: 'parent', generation: 0 }
const input = { title: 'Fixture soup', source_url: 'https://recipes.example.test/soup' }

describe('recipe source identity and household curation (D1)', () => {
  let d1: SqliteD1
  const create = (body: Record<string, unknown> = input, who = actor) => createD1Recipe(who, body, null, d1.db)
  const curate = (id: string, body: unknown, who = actor) => mutateD1Curation(who, id, body, d1.db)
  const collect = (body: unknown, who = actor) => mutateD1Collection(who, body, d1.db)
  const recipe = async () => ((await create()).body as { recipeId: string }).recipeId
  const collection = async (name = 'Weeknight') => ((await collect({ action: 'create', name })).body as any).collection as { id: string; revision: number }
  const favorite = (id: string) => d1.get<{ favorite: number }>('SELECT favorite FROM "Recipe" WHERE id = ?', id)!.favorite

  beforeEach(() => {
    d1 = createSqliteD1()
    d1.insert('Family', [
      { id: family, name: 'Fixture recipes', invite_code: 'fx-recipe-curation-a', features: { meals: true } },
      { id: other, name: 'Other fixture recipes', invite_code: 'fx-recipe-curation-b' },
    ])
    d1.insert('User', { id: user, family_id: family, role: 'parent', email: 'curation-fixture@example.test', name: 'Fixture parent' })
  })
  afterEach(() => d1.sql.close())

  it('converges same-source imports and creates another row only for an explicit copy', async () => {
    const results = await Promise.all([create(), create()])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    const first = d1.get<{ id: string }>('SELECT id FROM "Recipe" WHERE family_id = ?', family)!
    d1.run('UPDATE "Recipe" SET title = ? WHERE id = ?', 'Family edited title', first.id)
    expect((await create()).status).toBe(409)
    expect((await create({ ...input, source_copy: true })).status).toBe(201)
    expect(d1.count('Recipe', 'family_id = ?', family)).toBe(2)
    expect(d1.get<{ title: string }>('SELECT title FROM "Recipe" WHERE id = ?', first.id)!.title).toBe('Family edited title')
  })

  it('retains old description-only source imports without inventing a new recipe', async () => {
    d1.insert('Recipe', {
      id: 'fx-recipe-old',
      family_id: family,
      created_by: user,
      title: 'Old fixture',
      description: 'Source: https://recipes.example.test/soup?utm_source=old\nFamily notes',
    })
    expect((await create()).status).toBe(409)
    expect(d1.count('Recipe', 'family_id = ?', family)).toBe(1)
  })

  it('favorites and memberships preserve revision conflicts and delete only collection grouping', async () => {
    const id = await recipe(), c = await collection()
    const result = await curate(id, { revision: 0, favorite: true, collectionIds: [c.id] })
    expect(result.status).toBe(200)
    expect((await curate(id, { revision: 0, favorite: false, collectionIds: [] })).status).toBe(409)
    // Exact state retry converges without incrementing or overwriting again.
    const retry = await curate(id, { revision: 0, favorite: true, collectionIds: [c.id] })
    expect({ status: retry.status, body: retry.body }).toEqual({ status: result.status, body: result.body })
    expect((await collect({ action: 'rename', id: c.id, revision: 0, name: 'Quick meals' })).status).toBe(200)
    expect((await collect({ action: 'delete', id: c.id, revision: 0 })).status).toBe(409)
    expect((await collect({ action: 'delete', id: c.id, revision: 1 })).status).toBe(200)
    expect(d1.count('Recipe', 'id = ?', id)).toBe(1)
    expect(d1.count('RecipeCollectionEntry', 'recipe_id = ?', id)).toBe(0)
    expect(favorite(id)).toBe(1)
  })

  it('refuses foreign collections in both application validation and composite database ownership', async () => {
    const id = await recipe()
    d1.insert('RecipeCollection', { id: 'fx-foreign-collection', family_id: other, name: 'Other private group', name_key: 'other private group' })
    expect((await curate(id, { revision: 0, favorite: true, collectionIds: ['fx-foreign-collection'] })).status).toBe(404)
    expect(() => d1.insert('RecipeCollectionEntry', { recipe_id: id, collection_id: 'fx-foreign-collection', family_id: family })).toThrow()
    expect(favorite(id)).toBe(0)
  })

  it('current child role cannot write household curation', async () => {
    const id = await recipe()
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'child', user)
    const child = { ...actor, role: 'child' }
    expect((await curate(id, { revision: 0, favorite: true, collectionIds: [] }, child)).status).toBe(403)
    expect((await collect({ action: 'create', name: 'Not permitted' }, child)).status).toBe(403)
    // The old parent session is stale once the role changed.
    expect((await curate(id, { revision: 0, favorite: true, collectionIds: [] })).status).toBe(401)
    expect(favorite(id)).toBe(0)
  })
})
