import type { HomeChore, HomeMember } from '@/lib/home-summary'
import type { MemberProtocol } from '@/lib/member-subject-contract'
import { profileChoreProtocolRefusal } from '@/lib/chore-profile'

export interface HomeSummaryData {
  chores: HomeChore[]
  members: HomeMember[]
  toCheckCount: number
  choresHref: string | null
  /** The account-personal summary's selected subject protocol. */
  memberProtocol?: MemberProtocol
  /** A legacy summary must not silently drop a stored profile-only chore. */
  protocolError?: ReturnType<typeof profileChoreProtocolRefusal>
}
