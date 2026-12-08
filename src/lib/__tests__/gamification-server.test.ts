// Pure XP and streak helpers shared by the D1 chore check (awardChoreXP, the
// PostgreSQL award, was removed with the PostgreSQL storage path).
import { nextStreak, utcDayDiff, levelForXp } from '@/lib/gamification-server'

const NOW = new Date('2026-09-24T10:00:00Z')

describe('streak helpers', () => {
  it('utcDayDiff compares UTC dates only', () => {
    expect(utcDayDiff(new Date('2026-09-23T23:59:59Z'), new Date('2026-09-24T00:00:01Z'))).toBe(1)
    expect(utcDayDiff(new Date('2026-09-24T00:00:00Z'), new Date('2026-09-24T23:59:59Z'))).toBe(0)
  })

  it('nextStreak starts at 1 with no history and is at least 1 on the same day', () => {
    expect(nextStreak(0, null, NOW)).toBe(1)
    expect(nextStreak(0, NOW, NOW)).toBe(1)
  })

  it('levelForXp never lowers the level and can climb several levels', () => {
    expect(levelForXp(0, 3)).toBe(3)
    expect(levelForXp(350, 1)).toBe(4) // thresholds 100, 200, 300
  })
})
