// Grouped chore streak projection on D1 (ported from the PostgreSQL
// chore-streak-read.integration.test.ts): dense same-day completions count
// once, pending chores never extend a streak, and one household's query never
// reads another household's history.
import { createSqliteD1 } from '@/__tests__/helpers/d1-harness'
import { choreStreakDays } from '@/lib/chore-streak-read'
import { readD1ChoreStreaks } from '../chore-read-policy'

const families = ['streakint-family-a', 'streakint-family-b']
const users = ['streakint-user-a', 'streakint-user-b']
const now = new Date('2026-10-24T12:00:00.000Z')

describe('readD1ChoreStreaks', () => {
  it('deduplicates dense day completions and refuses foreign account history', async () => {
    const d1 = createSqliteD1()
    d1.insert('Family', families.map((id, i) => ({ id, name: `Streak fixture ${i}`, invite_code: `streakint-invite-${i}` })))
    d1.insert('User', users.map((id, i) => ({ id, family_id: families[i], role: 'parent', name: 'Fixture', email: `streak-${i}@example.test` })))
    const days = choreStreakDays(now)
    d1.insert(
      'Chore',
      users.flatMap((id, index) =>
        days.slice(0, index ? 7 : 3).flatMap((day, d) =>
          Array.from({ length: 30 }, (_, n) => ({
            id: `streakint-${index}-${d}-${n}`,
            family_id: families[index],
            title: 'Fixture content excluded from projection',
            assigned_to: id,
            created_by: id,
            due_date: new Date(`${day}T12:00:00Z`),
            completed_at: new Date(`${day}T12:00:00Z`),
            status: n % 2 ? 'completed' : 'verified',
          })),
        ),
      ),
    )
    d1.insert('Chore', {
      id: 'streakint-pending',
      family_id: families[0],
      title: 'Pending must not extend streak',
      assigned_to: users[0],
      created_by: users[0],
      due_date: new Date(`${days[3]}T12:00:00Z`),
      completed_at: new Date(`${days[3]}T12:00:00Z`),
      status: 'pending',
    })

    expect(await readD1ChoreStreaks(families[0], users, now, d1.db)).toEqual({ [users[0]]: 3, [users[1]]: 0 })
    expect(await readD1ChoreStreaks(families[1], [users[1]], now, d1.db)).toEqual({ [users[1]]: 7 })
  })
})
