/**
 * People on an event: PostgreSQL/Prisma side of src/lib/event-participants.ts.
 * The D1 side is src/lib/cloudflare/event-participants.ts; both resolve the
 * same household order, colours and "current members only" rule.
 */
import type { Prisma } from '@prisma/client'
import {
  resolveHouseholdPeople,
  type EventPerson, type HouseholdPersonRow,
} from './event-participants'

type Db = Pick<Prisma.TransactionClient, 'user' | 'householdMember' | 'eventParticipant'>

/** Current household people in household order, with resolved colours. */
export async function readHouseholdPeople(db: Pick<Db, 'user' | 'householdMember'>, familyId: string): Promise<Map<string, EventPerson>> {
  const [accounts, profiles] = await Promise.all([
    db.user.findMany({
      where: { family_id: familyId }, orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, board_color: true },
    }),
    // Standalone email-free profiles only: a profile mapped or linked to an
    // account is represented by that account, as on the Today board.
    db.householdMember.findMany({
      where: { family_id: familyId, archived_at: null, erasure_user_id: null, legacy_mapping: null, account_link: null },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, board_color: true },
    }),
  ])
  const rows: HouseholdPersonRow[] = [
    ...accounts.map((row) => ({ kind: 'account' as const, ...row })),
    ...profiles.map((row) => ({ kind: 'profile' as const, ...row })),
  ]
  return resolveHouseholdPeople(rows)
}
