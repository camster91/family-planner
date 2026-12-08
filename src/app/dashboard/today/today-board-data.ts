import { type SharedPreparationContext } from '@/lib/event-preparation/shared-discovery' 
import { type ShoppingSnapshot } from '@/lib/shopping-snapshot'
import type { FamilyFeatures } from '@/lib/features'
import { type MemberColorKey } from '@/lib/member-colors'
import {
  type DateKind,
  type InventoryLocation,
} from '@/lib/inventory'
import type { BoardWeather } from '@/lib/weather/board-weather'
import type { BoardDisplay } from '@/lib/ambient'
import { COMING_UP_DAYS } from '@/lib/board-constants'
import { type MemberProtocol } from '@/lib/member-subject-contract'
import { profileChoreProtocolRefusal, type ProfileChoreActionAvailability } from '@/lib/chore-profile'

export { COMING_UP_DAYS } from '@/lib/board-constants'
/** "Use soon" rows read for the board (it shows at most 5, then "N more"). */
export const MAX_USE_SOON = 50

export interface BoardMember {
  id: string
  /** Display name only. No email, age, avatar, role or points. */
  name: string
  /**
   * Board colour (#262): a palette key from src/lib/member-colors.ts, the
   * parent's choice or the deterministic fallback. Always shown next to the
   * name, never alone. Optional for clients built before #262.
   */
  color?: MemberColorKey
  /** Explicit subject identity for protocol 2 readers. */
  subject?: BoardSubject
}

/** The only subject identity that may cross the shared Today boundary. */
export type BoardSubject =
  { kind: 'account'; accountId: string; name: string } | { kind: 'profile'; memberId: string; name: string; color: MemberColorKey }

export interface BoardEvent {
  id: string
  title: string
  start: string
  end: string
  /**
   * No time of day (src/lib/all-day.ts): the board says "All day" and lists it
   * first. Only sent when true, so older clients and stored rows are unchanged.
   */
  allDay?: boolean
  isTask: boolean
  /** Subscribed calendar the event was imported from (#232), for the "From …" label. */
  source: { name: string; color: string | null } | null
  /**
   * Household member who added the event (#262), for the member colour and
   * name on the board. Null for imported events (subscribed calendars and
   * provider-synced calendars) and for a creator who is no
   * longer in the household. Events have no attendee field, so this is who
   * added it, not who attends. Optional for clients built before #262.
   */
  addedById?: string | null
  /**
   * People the event is for (people on events, default-off). When present and
   * non-empty the board shows these instead of who added it. Absent or empty
   * for clients and servers without the capability.
   */
  forPeople?: Array<{
    name: string
    color: MemberColorKey
    /**
     * The person's board member id (an account id, or `profile:<id>`), the
     * same id as in `members`. Optional: older servers and cached snapshots
     * send name and colour only.
     */
    id?: string
  }>
}

export interface BoardChore {
  id: string
  title: string
  /** `YYYY-MM-DD` (UTC calendar day of the stored date-only value). */
  dueDay: string
  status: string
  /** Legacy account id. Never contains a HouseholdMember id. */
  assigneeId?: string
  /** Protocol 2's explicit account/profile subject. */
  subject?: BoardSubject
  /** Per-row profile capability; paused recurring work stays readable but not actionable. */
  actionAvailability?: ProfileChoreActionAvailability
  /**
   * Picture key from the built-in chore icon set (#272), or null. A fixed
   * catalogue key, never user text, so it is safe for every audience including
   * the shared device (SHARED_DEVICE.md §9.1). Always sent by
   * `buildTodayBoard`; optional in the type for older callers and fixtures.
   */
  icon?: string | null
  /**
   * Set only by the client view model (`choresDueTodayByPerson`): open and
   * due before the viewer's local today. Never sent by the server.
   */
  overdue?: boolean
}

export interface BoardDinner {
  /** Another dinner exists for this day; this preview is not the full collection. */
  hasMoreDinners?: boolean
  id: string
  /** `YYYY-MM-DD` (UTC calendar day of the stored date-only value). */
  day: string
  recipeName: string | null
  cookName: string | null
  /**
   * Linked recipe (ADR-0007): title and prep time only, never the recipe's
   * description, instructions or the meal's `notes`. Null when unlinked.
   */
  recipeTitle?: string | null
  /** Recipe prep time in minutes, when linked and known. */
  prepMinutes?: number | null
  /**
   * How many of the linked recipe's ingredients are not in the household's
   * inventory on the dinner's day (#122), matched exactly like "What can I
   * cook" (`countMissingIngredients`). A count only, never the names.
   * Present only for a signed-in member when the `inventory` feature is on
   * and the recipe lists ingredients; never sent to a shared device
   * (SHARED_DEVICE.md §9.1 does not allow it). Omitted, not 0, when unknown.
   */
  missingIngredients?: number
}

/**
 * Inventory item to use soon (#263 data, #262 tile). Board-safe fields only
 * (`getUseSoonItems`): no amount, author, ingredient link or notes. The
 * client works out "expired / use today / use in N days" against the
 * viewer's local day, as it does for chores and dinners.
 */
export interface BoardUseSoonItem {
  id: string
  /** Household food name, like a grocery item already on the board. */
  name: string
  location: InventoryLocation
  /** `YYYY-MM-DD` expiry day. */
  expiresOn: string
  /**
   * What the day means (#158): `best_before` or `use_by`. Optional so an
   * older cached DTO still renders (read as best before).
   */
  dateKind?: DateKind
}

/** A household photo chosen by a parent for the calm display (#271). */
export interface BoardPhoto {
  /** `Upload.id` of the household's own upload. */
  id: string
  /** Same-origin, household-scoped file URL (`/api/files/chores/<filename>`). */
  url: string
}

/**
 * Fridge calm display settings (#271). `photos` is present only for a
 * signed-in member; the shared-device audience never gets it
 * (SHARED_DEVICE.md §9.1 and its open question).
 */
export interface BoardDisplayData extends BoardDisplay {
  photos?: BoardPhoto[]
}

/** Where the board may link, already filtered by role and feature flags. */
export interface BoardLinks {
  calendar: string | null
  chores: string | null
  meals: string | null
  lists: string | null
  features: string | null
  /** Food inventory page (#263); optional for boards built before it. */
  inventory?: string | null
}

export interface TodayBoardData {
  /** Server time the snapshot was built (ISO). */
  generatedAt: string
  /** Subject protocol used to build this snapshot; routes must echo this to clients. */
  memberProtocol?: MemberProtocol
  members: BoardMember[]
  events: BoardEvent[]
  chores: BoardChore[]
  /** Online shared-schedule title context only; deliberately omitted by cache schema. */
  sharedPreparationContext?: SharedPreparationContext
  /** null when meal planning is turned off for the household. */
  dinners: BoardDinner[] | null
  /** null when the role may not open lists (never for the current roles), or for a device when lists are off. */
  shopping: ShoppingSnapshot | null
  /** Device-only, bounded list choices; absent on older servers and person boards. */
  groceryLists?: Array<{ id: string; name: string }>
  /**
   * Items to use soon (#263), expired or expiring within a few days, soonest
   * first. null when the household's `inventory` feature is off. Optional for
   * clients built before the tile.
   */
  useSoon?: BoardUseSoonItem[] | null
  links: BoardLinks
  /**
   * Weather tile (#262): null when the household has not opted in, the server
   * kill switch is off, or the forecast is unavailable (the tile is hidden).
   * Filled by the caller from src/lib/weather/board-weather.ts, not by
   * buildTodayBoard. Optional for clients built before #262.
   */
  weather?: BoardWeather | null
  /**
   * Calm display and night hours (#271), filled by loadTodayBoard
   * (./board-snapshot.ts). Optional for clients built before #271.
   */
  display?: BoardDisplayData
  /**
   * Opaque change version (#271). The board polls the version route and
   * re-fetches only when the answer differs. Optional for older servers.
   */
  version?: string
  /** A protocol-1 reader must not render a profile-only row. */
  protocolError?: ReturnType<typeof profileChoreProtocolRefusal>
}

interface BuildTodayBoardBase {
  familyId: string
  features: FamilyFeatures
  now?: Date
}

/**
 * `audience: 'person'` (default): links follow the member's role.
 * `audience: 'device'` (shared tablet, #157/#240): no role exists, so every
 * link is null and shopping follows only the `lists` feature. A device must
 * never be passed as `role: null`, which `allowedLink` treats as non-kid.
 */
export type BuildTodayBoardOptions = BuildTodayBoardBase &
  ({ audience?: 'person'; role: string | null | undefined } | { audience: 'device'; role?: never }) & {
    /** Server-selected member subject protocol. Defaults to legacy account protocol 1. */
    memberProtocol?: MemberProtocol
  }
