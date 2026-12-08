// Allowance create replay integrity on D1 (ported from
// person-allowance-create.integration.test.ts) through the real POST
// /api/allowance route. The receipt and the allowance commit in one native D1
// batch; concurrent same-key creates converge to one row and one receipt.
// The two Postgres advisory-lock cases (member/household deletion waiting on
// a lock) have no D1 equivalent: D1 has no interactive locks, and a deletion
// that lands between plan and commit fails the batch's read witness instead.
// That stale-membership case is covered below as "membership changed".
import { json, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { POST } from '@/app/api/allowance/route'

const FAMILY = 'allowance-create-int-family'
const OTHER_FAMILY = 'allowance-create-int-other'
const PARENT = 'allowance-create-int-parent'
const CHILD = 'allowance-create-int-child'
const OTHER_CHILD = 'allowance-create-int-other-child'
const TEEN = 'allowance-create-int-teen'
const key = (label: string) => `allowance-create-${label}-20261011`
const input = (to_user_id = CHILD, amount = 7) => ({ to_user_id, amount, reason: 'Weekly allowance' })

describe('person allowance create replay integrity on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY,
      features: { allowance: true },
      members: [
        { id: PARENT, role: 'parent' },
        { id: CHILD, role: 'child' },
        { id: TEEN, role: 'teen' },
      ],
    })
    d1.seed.household({ id: OTHER_FAMILY, features: { allowance: true }, members: [{ id: OTHER_CHILD, role: 'child' }] })
  })

  const create = (body: unknown, requestKey?: string, as = PARENT) =>
    POST(routeRequest('/api/allowance', { as, body, headers: requestKey ? { 'Idempotency-Key': requestKey } : undefined }))
  const allowances = () => d1.count('Allowance', 'family_id = ?', FAMILY)

  it('converges concurrent same-key creates to one allowance and one replay receipt', async () => {
    const requestKey = key('concurrent')
    const responses = await Promise.all(Array.from({ length: 8 }, () => create(input(), requestKey)))

    const original = responses.filter((r) => r.status === 201 && r.headers.get('Idempotency-Replayed') === null)
    expect(original).toHaveLength(1)
    const bodies: Array<{ allowance?: { id: string } }> = []
    for (const response of responses) {
      const { status, body } = await json(response)
      if (status === 409) {
        expect(body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS')
        continue
      }
      expect(status).toBe(201)
      if (response !== original[0]) expect(response.headers.get('Idempotency-Replayed')).toBe('true')
      bodies.push(body)
    }
    expect(new Set(bodies.map((b) => b.allowance?.id)).size).toBe(1)
    expect(allowances()).toBe(1)
    expect(d1.count('IdempotencyRecord', 'family_id = ? AND key = ? AND response_status = 201', FAMILY, requestKey)).toBe(1)

    const replay = await create(input(), requestKey)
    expect(replay.status).toBe(201)
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true')
    expect(allowances()).toBe(1)
  })

  it('rejects a changed payload with the canonical replay conflict and creates no second row', async () => {
    const requestKey = key('changed')
    expect((await create(input(), requestKey)).status).toBe(201)
    const changed = await json(await create(input(CHILD, 8), requestKey))
    expect(changed.status).toBe(422)
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
    expect(allowances()).toBe(1)
  })

  it('rechecks parent role and recipient membership', async () => {
    expect((await create(input(), undefined, CHILD)).status).toBe(403)
    expect(allowances()).toBe(0)

    const foreign = await json(await create(input(OTHER_CHILD)))
    expect(foreign.status).toBe(400)
    expect(allowances()).toBe(0)
    expect(d1.count('Allowance', 'family_id = ?', OTHER_FAMILY)).toBe(0)
  })

  it('replays the committed allowance after the first response is discarded', async () => {
    const requestKey = key('response-loss')
    const first = await json(await create(input(TEEN, 12), requestKey))
    expect(first.status).toBe(201)
    expect(allowances()).toBe(1)

    const retry = await create(input(TEEN, 12), requestKey)
    expect(retry.status).toBe(201)
    expect(retry.headers.get('Idempotency-Replayed')).toBe('true')
    expect((await json(retry)).body).toEqual(first.body)
    expect(allowances()).toBe(1)
  })

  it('does not replay or create once the parent has left the household', async () => {
    const requestKey = key('membership-changed')
    expect((await create(input(), requestKey)).status).toBe(201)
    d1.run('UPDATE "User" SET family_id = NULL WHERE id = ?', PARENT)
    const replay = await create(input(), requestKey)
    expect(replay.status).not.toBe(201)
    expect(replay.headers.get('Idempotency-Replayed')).toBeNull()
    expect(allowances()).toBe(1)
  })
})
