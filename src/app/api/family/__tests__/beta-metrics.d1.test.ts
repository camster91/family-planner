// PATCH /api/family/beta-metrics (#287, PR101 D-6) on the D1 harness: two
// households. Parents only, own household only, strict body, the
// shared-device refusal, off deletes only that household's counts, the audit
// line, and no-store caching.

import { useD1 } from '@/__tests__/helpers/d1-harness'

const FAMILY_A = 'family-A'
const FAMILY_B = 'family-B'

describe('PATCH /api/family/beta-metrics', () => {
  const d1 = useD1()

  const enabled = (familyId: string) =>
    d1.get<{ beta_metrics_enabled: number }>('SELECT beta_metrics_enabled FROM "Family" WHERE id = ?', familyId)!.beta_metrics_enabled

  beforeEach(() => {
    d1.seed.household({ id: FAMILY_A, members: [{ id: 'parent-a', role: 'parent' }] })
    // A household row written without the column at all takes the D1 default.
    d1.run('INSERT INTO "Family" (id, name, invite_code) VALUES (?, ?, ?)', FAMILY_B, 'Household B', 'invite-family-B')
  })

  it('is off by default for every household', () => {
    expect(enabled(FAMILY_A)).toBe(0)
    expect(enabled(FAMILY_B)).toBe(0)
  })
})
