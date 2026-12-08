// Legacy page-view retention on D1 (#136, #140; ported from the PostgreSQL
// legacy-analytics.integration.test.ts). The prune filter (prefix match minus
// real household types, household scope, cutoff, live session) runs as the
// production SQL on the real migrations.
import { createSqliteD1 } from '@/__tests__/helpers/d1-harness'
import { LEGACY_ANALYTICS_RETENTION_MS } from '@/lib/legacy-analytics'
import { pruneD1LegacyAnalytics } from '../legacy-analytics'

const FAM = 'legacyan-family'
const FAM2 = 'legacyan-family-2'
const U1 = 'legacyan-user'
const U2 = 'legacyan-user-2'
const NOW = new Date('2026-09-30T12:00:00Z')
const DAY = 86_400_000

function seeded() {
  const d1 = createSqliteD1()
  d1.insert('Family', [
    { id: FAM, name: 'Legacy home', invite_code: 'legacyan-invite' },
    { id: FAM2, name: 'Legacy other', invite_code: 'legacyan-invite-2' },
  ])
  d1.insert('User', [
    { id: U1, email: 'a@legacyan.test', name: 'Ash', role: 'parent', family_id: FAM, token_version: 0 },
    { id: U2, email: 'b@legacyan.test', name: 'Bo', role: 'parent', family_id: FAM2, token_version: 0 },
  ])
  const old = new Date(NOW.getTime() - LEGACY_ANALYTICS_RETENTION_MS - DAY)
  const recent = new Date(NOW.getTime() - 10 * DAY)
  const row = (id: string, family_id: string, user_id: string, type: string, created_at: Date) => ({ id, family_id, user_id, type, title: type, created_at })
  d1.insert('Activity', [
    row('legacyan-old-view', FAM, U1, 'event_page_view', old),
    row('legacyan-old-click', FAM, U1, 'event_cta_click', old),
    row('legacyan-new-view', FAM, U1, 'event_page_view', recent),
    row('legacyan-old-created', FAM, U1, 'event_created', old),
    row('legacyan-old-imported', FAM, U1, 'events_imported', old),
    row('legacyan-old-chore', FAM, U1, 'chore_completed', old),
    row('legacyan-other-old-view', FAM2, U2, 'event_page_view', old),
  ])
  return d1
}

const left = (d1: ReturnType<typeof seeded>) => d1.all<{ id: string }>('SELECT id FROM "Activity" ORDER BY id').map((r) => r.id)

describe('pruneD1LegacyAnalytics', () => {
  it('deletes only old legacy rows of the one household', async () => {
    const d1 = seeded()
    expect(await pruneD1LegacyAnalytics({ userId: U1, familyId: FAM, generation: 0 }, NOW, d1.db)).toBe(2)
    expect(left(d1)).toEqual([
      'legacyan-new-view',
      'legacyan-old-chore',
      'legacyan-old-created',
      'legacyan-old-imported',
      'legacyan-other-old-view',
    ])
  })

  it('deletes nothing for a revoked session or an actor outside the household', async () => {
    const d1 = seeded()
    const before = left(d1)
    expect(await pruneD1LegacyAnalytics({ userId: U1, familyId: FAM, generation: 1 }, NOW, d1.db)).toBe(0)
    expect(await pruneD1LegacyAnalytics({ userId: U2, familyId: FAM, generation: 0 }, NOW, d1.db)).toBe(0)
    expect(left(d1)).toEqual(before)
  })
})
