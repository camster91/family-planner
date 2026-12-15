/**
 * Fabricated households for the local load-test runner (#137).
 *
 * Everything here is SYNTHETIC: invented names, `example.test` emails, no row
 * copied from a real household. `buildLoadDataset` is pure: the same options
 * give a deep-equal dataset. Every date derives from `options.anchor`.
 *
 * Rules every row follows:
 * - Every id starts with `lt_` and carries the household ordinal (`lt_h003_...`).
 *   `deleteSqlStatements()` removes the dataset by that prefix.
 * - Every human-readable text column (see TEXT_COLUMNS) carries the household
 *   `marker` (`LTMARK-h003`), so a response that shows another household's
 *   marker is a leak. Ordinals are zero-padded to one width, so no marker is a
 *   prefix of another.
 * - About 20% of sort keys (positions, dates) repeat the previous row's value;
 *   ids stay unique.
 * - Dates are spread over past, today and future.
 * - Columns the D1 schema fills with random values (food_generation,
 *   schedule_generation, responsibility_generation) are left to their defaults,
 *   so they are not part of the dataset.
 *
 * Cardinalities follow docs/testing/CAPACITY_MODEL.md ("Deterministic
 * fabricated datasets"). `scale` (0, 1] shrinks every count there; each stays
 * at least 1.
 *
 * Simplified:
 * - Recurring event roots are `EventSeries` rows (every week, time zone UTC so
 *   occurrence starts are plain 7-day steps) plus their occurrence `Event`
 *   rows, written from 3 weeks before the anchor to 17 weeks after it (21 per
 *   root, not scaled). `generated_through` is anchor + 120 days, so the app's
 *   read-time top-up has nothing to write unless the run starts more than about
 *   a week after the anchor. The household zone in the capacity model is
 *   America/Toronto; UTC was chosen to avoid computing DST here.
 * - Inventory adjustments are plain 'consume' history rows of 1 unit each,
 *   chained so the last `amount_after` equals the item's amount. No idempotency
 *   receipts (request_id is null), so none of them can be undone.
 * - Every other list gets 5 items; every other project gets 5 tasks.
 *
 * SKIPPED (see the SKIPPED export): rows whose invariants plain inserts can't
 * meet, or which the brief left out.
 *
 * Must stay importable by plain Node type stripping: `import type` only, no
 * enums, namespaces, parameter properties or path aliases.
 */
import type { DatasetCounts, HouseholdProfile, LoadAccount, LoadDataset, LoadHousehold } from './types.ts'

export const LOAD_ID_PREFIX = 'lt_'
export const LOAD_DATASET_VERSION = 'herewoven.load.dataset.v1'
export const DEFAULT_LOAD_SEED = 'herewoven.load.v1'
export const LOAD_EMAIL_DOMAIN = 'example.test'
export const LOAD_MARKER_PREFIX = 'LTMARK-'

export const PROFILES: readonly HouseholdProfile[] = ['ordinary', 'calendar', 'grocery', 'history']

/** What the dataset does not seed, and why. */
export const SKIPPED: ReadonlyArray<{ table: string; reason: string }> = [
  {
    table: 'FamilyMeal / MealPlan / MealPrepSession / MealBatch',
    reason: 'meal and prep-session invariants (food generations, batch consumption) need the domain writers',
  },
  {
    table: 'Reward / RewardRedemption / Allowance / Transaction',
    reason: 'receipts and credit balances must stay consistent; plain rows would bypass them',
  },
  {
    table: 'HouseholdMember / HouseholdDevice / DevicePairing',
    reason: 'email-free profiles and the shared tablet need the profile-link and pairing protocols',
  },
  {
    table: 'EventParticipant / ChoreAssignment / ResponsibilityState',
    reason: 'participant and responsibility rows are proved against members by the app',
  },
  {
    table: 'Event (paused or unknown routine definitions)',
    reason: 'routine series need the routine protocol',
  },
  {
    table: 'Session / IdempotencyRecord',
    reason: 'tokens and request bodies are never stored in the dataset',
  },
]

/** Every FeatureKey in src/lib/features.ts, all on, so every gated route works. */
export const LOAD_FEATURES: Readonly<Record<string, boolean>> = {
  chores: true,
  calendar: true,
  lists: true,
  family: true,
  meals: true,
  notes: true,
  anniversaries: true,
  locations: true,
  pickups: true,
  allowance: true,
  rewards: true,
  budget: true,
  projects: true,
  messages: true,
  analytics: true,
  wishlist: true,
  travel: true,
  emergency: true,
  handoff: true,
  'sick-days': true,
  gamification: true,
  inventory: true,
  assistant: true,
}

/** Tables in foreign-key order (parents first). */
export const LOAD_TABLES = [
  'Family',
  'User',
  'EventSeries',
  'Event',
  'List',
  'ListItem',
  'Chore',
  'Ingredient',
  'InventoryItem',
  'InventoryAdjustment',
  'Recipe',
  'RecipeIngredient',
  'Project',
  'ProjectTask',
  'PinnedNote',
  'WishlistItem',
  'Notification',
  'AuditLog',
] as const
export type LoadTable = (typeof LOAD_TABLES)[number]

/** Human-readable columns per table. Every non-null value carries the household marker. */
export const TEXT_COLUMNS: Readonly<Record<LoadTable, readonly string[]>> = {
  Family: ['name'],
  User: ['name'],
  EventSeries: ['title', 'description', 'location'],
  Event: ['title', 'description', 'location'],
  List: ['name', 'description'],
  ListItem: ['content', 'notes'],
  Chore: ['title', 'description', 'verified_notes'],
  Ingredient: ['name'],
  InventoryItem: ['name'],
  InventoryAdjustment: [],
  Recipe: ['title', 'description', 'instructions'],
  RecipeIngredient: ['note'],
  Project: ['name', 'description'],
  ProjectTask: ['title', 'description'],
  PinnedNote: ['title', 'body'],
  WishlistItem: ['title', 'description'],
  Notification: ['title', 'message'],
  AuditLog: ['summary'],
}

/** The column that ties a row to its household, directly or through a parent row. */
export const OWNER_COLUMN: Readonly<Record<LoadTable, string>> = {
  Family: 'id',
  User: 'family_id',
  EventSeries: 'family_id',
  Event: 'family_id',
  List: 'family_id',
  ListItem: 'list_id',
  Chore: 'family_id',
  Ingredient: 'family_id',
  InventoryItem: 'family_id',
  InventoryAdjustment: 'family_id',
  Recipe: 'family_id',
  RecipeIngredient: 'recipe_id',
  Project: 'family_id',
  ProjectTask: 'project_id',
  PinnedNote: 'family_id',
  WishlistItem: 'family_id',
  Notification: 'user_id',
  AuditLog: 'family_id',
}

export interface ProfileCounts {
  events: number
  recurringRoots: number
  lists: number
  itemsInLargestList: number
  stock: number
  adjustments: number
  choreRoots: number
  choreOccurrences: number
  recipes: number
  linesPerRecipe: number
  projects: number
  tasksInLargestProject: number
  notes: number
  wishlist: number
  notifications: number
  audit: number
}

/** The capacity-model table, per household. */
export const PROFILE_COUNTS: Readonly<Record<HouseholdProfile, Readonly<ProfileCounts>>> = {
  ordinary: {
    events: 100,
    recurringRoots: 10,
    lists: 8,
    itemsInLargestList: 50,
    stock: 100,
    adjustments: 300,
    choreRoots: 20,
    choreOccurrences: 200,
    recipes: 40,
    linesPerRecipe: 12,
    projects: 6,
    tasksInLargestProject: 40,
    notes: 30,
    wishlist: 30,
    notifications: 100,
    audit: 300,
  },
  calendar: {
    events: 2400,
    recurringRoots: 100,
    lists: 8,
    itemsInLargestList: 50,
    stock: 100,
    adjustments: 300,
    choreRoots: 20,
    choreOccurrences: 200,
    recipes: 40,
    linesPerRecipe: 12,
    projects: 6,
    tasksInLargestProject: 40,
    notes: 30,
    wishlist: 30,
    notifications: 100,
    audit: 300,
  },
  grocery: {
    events: 100,
    recurringRoots: 10,
    lists: 20,
    itemsInLargestList: 2000,
    stock: 2000,
    adjustments: 10000,
    choreRoots: 20,
    choreOccurrences: 200,
    recipes: 200,
    linesPerRecipe: 40,
    projects: 6,
    tasksInLargestProject: 40,
    notes: 100,
    wishlist: 100,
    notifications: 500,
    audit: 1000,
  },
  history: {
    events: 500,
    recurringRoots: 100,
    lists: 8,
    itemsInLargestList: 250,
    stock: 500,
    adjustments: 10000,
    choreRoots: 500,
    choreOccurrences: 10000,
    recipes: 100,
    linesPerRecipe: 20,
    projects: 20,
    tasksInLargestProject: 2000,
    notes: 500,
    wishlist: 500,
    notifications: 5000,
    audit: 10000,
  },
}

/** Items in every list but the largest, and tasks in every project but the largest. */
export const SMALL_LIST_ITEMS = 5
export const SMALL_PROJECT_TASKS = 5
/** Occurrence rows written per recurring event root: weeks -3 .. +17 around the anchor. */
export const SERIES_FIRST_WEEK = -3
export const SERIES_OCCURRENCES = 21
const SERIES_GENERATED_THROUGH_DAYS = 120

/** Counts for one household at a scale; every count stays at least 1. */
export function profileCounts(profile: HouseholdProfile, scale = 1): ProfileCounts {
  const base = PROFILE_COUNTS[profile]
  const out = {} as ProfileCounts
  for (const key of Object.keys(base) as Array<keyof ProfileCounts>)
    out[key] = Math.max(1, Math.round(base[key] * scale))
  return out
}

export interface LoadDatasetOptions {
  seed?: string
  /** The instant every date derives from. Required so callers own the clock. */
  anchor: Date
  households: Record<HouseholdProfile, number>
  /** Ordinary households seeded but never used for traffic. Default 2. */
  sentinels?: number
  /** (0, 1]: shrinks the per-household counts for a quick run. Default 1. */
  scale?: number
  /** Stored as every account's password. The caller hashes a fabricated password. */
  passwordHash: string
}

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/**
 * Long text with many scripts, emoji (including a joined family emoji) and
 * SQL-sensitive characters, for wrapping, byte counts and escaping.
 */
export const LONG_UNICODE_TEXT =
  'Café crème brûlée, naïve façade, jalapeño piñata, Ærøskøbing, Łódź. ' +
  '日本語のテキストと中文文本。 한국어 문장. Ελληνικά κείμενα. Кириллица тоже. ' +
  'עברית טקסט מימין לשמאל. نص عربي من اليمين إلى اليسار. हिन्दी पाठ. ' +
  'Emoji: 👨‍👩‍👧‍👦 🍎🥦🧺✅ 🏳️‍🌈. ' +
  'O\'Brien\'s "quoted" note; semi;colons -- not a comment /* nor this */ 100% \\ backslash. ' +
  'This sentence repeats so the text runs long enough to wrap and truncate on a 390px phone. ' +
  'This sentence repeats so the text runs long enough to wrap and truncate on a 390px phone.'

// ---------------------------------------------------------------------------
// Deterministic helpers.

/** FNV-1a 32-bit hash of a string. */
function hash32(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** mulberry32: small seeded PRNG in [0, 1). */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Every 5th row repeats the previous row's sort key: 20% equal keys, ids unique. */
const tie = (i: number) => (i % 5 === 4 ? i - 1 : i)
const pad = (n: number, width = 4) => String(n).padStart(width, '0')

const EVENT_TYPES = ['school', 'work', 'appointment', 'sports', 'family', 'other'] as const
const LIST_TYPES = ['grocery', 'todo', 'shopping'] as const
const ITEM_CATEGORIES = ['Produce', 'Dairy', 'Bakery', 'Pantry', 'Household', 'Frozen'] as const
const INVENTORY_LOCATIONS = ['fridge', 'freezer', 'pantry'] as const
const INVENTORY_CATEGORIES = [
  'produce',
  'dairy_eggs',
  'meat_fish',
  'bakery',
  'leftovers',
  'dry_goods',
  'snacks_drinks',
  'condiments',
  'other',
] as const
const UNITS = ['pcs', 'g', 'kg', 'ml', 'l', 'box'] as const
const NOTE_COLORS = ['yellow', 'pink', 'blue', 'green', 'purple'] as const
const WISHLIST_STATUSES = ['idle', 'on_the_way', 'received', 'denied'] as const
const NOTIFICATION_TYPES = ['chore', 'reward', 'event', 'message', 'system'] as const
const AUDIT_ACTIONS = [
  ['feature.turned_on', 'feature'],
  ['feature.turned_off', 'feature'],
  ['member.joined', 'member'],
  ['board_settings.changed', 'family'],
  ['invite_code.rotated', 'family'],
] as const
const PROJECT_COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6'] as const
const FOODS = [
  'Milk',
  'Eggs',
  'Bread',
  'Apples',
  'Bananas',
  'Rice',
  'Pasta',
  'Tomatoes',
  'Onions',
  'Carrots',
  'Cheddar',
  'Yogurt',
  'Butter',
  'Spinach',
  'Chicken',
  'Tofu',
  'Lentils',
  'Oats',
  'Coffee',
  'Tea',
] as const

type Row = Record<string, unknown>

interface HouseholdSpec {
  ordinal: number
  profile: HouseholdProfile
  sentinel: boolean
}

/** Build the whole dataset. Pure and deterministic. */
export function buildLoadDataset(options: LoadDatasetOptions): LoadDataset {
  const seed = options.seed ?? DEFAULT_LOAD_SEED
  const sentinels = options.sentinels ?? 2
  const scale = options.scale ?? 1
  if (!(options.anchor instanceof Date) || Number.isNaN(options.anchor.getTime()))
    throw new Error('anchor must be a valid Date')
  if (!(scale > 0 && scale <= 1)) throw new Error('scale must be in (0, 1]')
  if (!Number.isInteger(sentinels) || sentinels < 0) throw new Error('sentinels must be a whole number >= 0')
  if (typeof options.passwordHash !== 'string' || !options.passwordHash) throw new Error('passwordHash is required')
  const households: Record<HouseholdProfile, number> = {
    ordinary: 0,
    calendar: 0,
    grocery: 0,
    history: 0,
  }
  for (const profile of PROFILES) {
    const n = options.households[profile] ?? 0
    if (!Number.isInteger(n) || n < 0) throw new Error(`households.${profile} must be a whole number >= 0`)
    households[profile] = n
  }

  const specs: HouseholdSpec[] = []
  for (const profile of PROFILES)
    for (let i = 0; i < households[profile]; i++) specs.push({ ordinal: specs.length + 1, profile, sentinel: false })
  for (let i = 0; i < sentinels; i++)
    specs.push({
      ordinal: specs.length + 1,
      profile: 'ordinary',
      sentinel: true,
    })
  const width = Math.max(3, String(specs.length).length)

  const tables = new Map<LoadTable, Row[]>(LOAD_TABLES.map((t) => [t, []]))
  const out: LoadHousehold[] = []
  for (const spec of specs) {
    out.push(buildHousehold(spec, width, seed, options.anchor.getTime(), scale, options.passwordHash, tables))
  }

  const counts: DatasetCounts = {}
  for (const table of LOAD_TABLES) counts[table] = tables.get(table)!.length

  return {
    manifest: {
      version: LOAD_DATASET_VERSION,
      seed,
      anchor: new Date(options.anchor.getTime()).toISOString(),
      households,
      sentinels,
      counts,
    },
    households: out,
    tables: LOAD_TABLES.map((table) => ({ table, rows: tables.get(table)! })),
  }
}

function buildHousehold(
  spec: HouseholdSpec,
  width: number,
  seed: string,
  anchorMs: number,
  scale: number,
  passwordHash: string,
  tables: Map<LoadTable, Row[]>,
): LoadHousehold {
  const tag = `h${String(spec.ordinal).padStart(width, '0')}`
  const familyId = `${LOAD_ID_PREFIX}${tag}`
  const p = `${familyId}_`
  const marker = `${LOAD_MARKER_PREFIX}${tag}`
  const c = profileCounts(spec.profile, scale)
  const rand = prng(hash32(`${seed}:${tag}`))
  const push = (table: LoadTable, row: Row) => tables.get(table)!.push(row)
  /** Every 10th row gets the long text (marker first, so clipping keeps it). */
  const long = (i: number, short: string) =>
    i % 10 === 7 ? `${marker} ${short} ${LONG_UNICODE_TEXT}` : `${short} ${marker}`

  const at = (offsetMs: number) => new Date(anchorMs + offsetMs)
  const anchorDay = Math.floor(anchorMs / DAY) * DAY
  const day = (n: number) => new Date(anchorDay + n * DAY)
  const created = at(-400 * DAY)

  // ---------- Family and accounts ----------
  push('Family', {
    id: familyId,
    name: `Load household ${tag} (${spec.profile}${spec.sentinel ? ', sentinel' : ''}) ${marker}`,
    invite_code: `ltinvite${tag}`,
    features: { ...LOAD_FEATURES },
    created_at: created,
  })
  const account = (key: string, role: LoadAccount['role'], label: string): LoadAccount => ({
    id: `${p}u_${key}`,
    email: `${key}.${familyId}@${LOAD_EMAIL_DOMAIN}`,
    role,
    name: `${label} ${marker}`,
  })
  const accounts = {
    parent1: account('parent1', 'parent', 'Parent One'),
    parent2: account('parent2', 'parent', 'Parent Two'),
    teen: account('teen', 'teen', 'Teen'),
    child: account('child', 'child', 'Child'),
  }
  const people = [accounts.parent1, accounts.parent2, accounts.teen, accounts.child]
  for (const a of people) {
    push('User', {
      id: a.id,
      email: a.email,
      password: passwordHash,
      name: a.name,
      role: a.role,
      age: a.role === 'parent' ? null : a.role === 'teen' ? 15 : 8,
      family_id: familyId,
      email_verified: true,
      token_version: 0,
      created_at: created,
    })
  }
  const parent = accounts.parent1.id
  const kids = [accounts.teen.id, accounts.child.id, accounts.parent2.id]

  // ---------- Events: one-off events across the viewed year ----------
  for (let i = 0; i < c.events; i++) {
    const j = tie(i)
    // Index 0 is today; the rest spread over about half a year each side.
    const d = i === 0 ? 0 : Math.round((j * 365) / c.events) - 182
    const start = day(d).getTime() + (8 + (j % 12)) * HOUR
    const allDay = j % 25 === 11
    push('Event', {
      id: `${p}ev_${pad(i, 5)}`,
      family_id: familyId,
      title: long(i, `Event ${i}`),
      description: i % 3 === 0 ? `Notes for event ${i} ${marker}` : null,
      start_time: new Date(start),
      end_time: new Date(allDay ? start + DAY - 60_000 : start + (1 + (j % 3)) * HOUR),
      location: i % 4 === 0 ? `Place ${i % 9} ${marker}` : null,
      event_type: EVENT_TYPES[j % EVENT_TYPES.length],
      is_task: i % 20 === 5,
      created_by: i % 3 === 2 ? accounts.parent2.id : parent,
      created_at: created,
      updated_at: created,
      all_day: allDay,
      series_id: null,
      series_occurrence_start: null,
    })
  }

  // ---------- Recurring event roots: weekly EventSeries + occurrence rows ----------
  for (let r = 0; r < c.recurringRoots; r++) {
    const seriesId = `${p}ser_${pad(r)}`
    const title = `Weekly ${r} ${marker}`
    const duration = HOUR
    const firstStart = day(SERIES_FIRST_WEEK * 7 + (tie(r) % 7)).getTime() + (7 + (r % 10)) * HOUR
    push('EventSeries', {
      id: seriesId,
      family_id: familyId,
      created_by: parent,
      every: 'week',
      time_zone: 'UTC',
      anchor_start: firstStart,
      duration_ms: duration,
      until_day: null,
      title,
      description: null,
      location: null,
      event_type: EVENT_TYPES[r % EVENT_TYPES.length],
      participants: '[]',
      generated_through: anchorMs + SERIES_GENERATED_THROUGH_DAYS * DAY,
      created_at: created,
      updated_at: created,
      all_day: false,
    })
    for (let k = 0; k < SERIES_OCCURRENCES; k++) {
      const start = firstStart + k * 7 * DAY
      push('Event', {
        // Same shape as seriesEventId() in src/lib/event-series.ts, so a top-up never writes it twice.
        id: `${seriesId}_${Math.trunc(start / 1000).toString(36)}`,
        family_id: familyId,
        title,
        description: null,
        start_time: new Date(start),
        end_time: new Date(start + duration),
        location: null,
        event_type: EVENT_TYPES[r % EVENT_TYPES.length],
        is_task: false,
        created_by: parent,
        created_at: created,
        updated_at: created,
        all_day: false,
        series_id: seriesId,
        series_occurrence_start: start,
      })
    }
  }

  // ---------- Lists: the first is the shared grocery list and the largest ----------
  const listIds: string[] = []
  for (let l = 0; l < c.lists; l++) {
    const id = `${p}list_${pad(l, 3)}`
    listIds.push(id)
    const type = LIST_TYPES[l % LIST_TYPES.length]
    push('List', {
      id,
      family_id: familyId,
      name: l === 0 ? `Shared groceries ${marker}` : long(l, `List ${l} (${type})`),
      type,
      description: l % 2 === 1 ? `About list ${l} ${marker}` : null,
      created_by: l % 2 === 0 ? parent : accounts.parent2.id,
      created_at: at(-60 * DAY + l * HOUR),
      updated_at: at(-DAY + l * HOUR),
    })
    const items = l === 0 ? c.itemsInLargestList : SMALL_LIST_ITEMS
    for (let i = 0; i < items; i++) {
      const checked = i % 5 === 2
      const by = people[i % people.length].id
      const when = at(-30 * DAY + tie(i) * 60_000)
      push('ListItem', {
        id: `${p}li_${pad(l, 3)}_${pad(i, 5)}`,
        list_id: id,
        content: long(i, `${FOODS[i % FOODS.length]} ${i}`),
        checked,
        quantity: 1 + (i % 4),
        purchased: checked,
        category: type === 'todo' ? null : ITEM_CATEGORIES[i % ITEM_CATEGORIES.length],
        notes: i % 6 === 1 ? `Note ${i} ${marker}` : null,
        added_by: by,
        checked_by: checked ? parent : null,
        checked_at: checked ? at(-(i % 48) * HOUR) : null,
        position: tie(i),
        created_at: when,
        updated_at: when,
      })
    }
  }

  // ---------- Chores: weekly roots (templates) plus dated occurrences ----------
  // As in src/lib/fixtures/dataset.ts: the root has is_template=1 and
  // recurrence_id = its own id; occurrences point at it, one per week.
  // (recurrence_id, due_date) is unique, so a root's dates never repeat;
  // roots that share a base day give the 20% equal due dates.
  const choreIds: string[] = []
  const choreIdsDue: Array<{ id: string; due: number }> = []
  const perRoot = Math.floor(c.choreOccurrences / c.choreRoots)
  const extra = c.choreOccurrences % c.choreRoots
  for (let r = 0; r < c.choreRoots; r++) {
    const rootId = `${p}ch_${pad(r)}`
    const base = (tie(r) % 7) - 3
    const assignee = kids[r % kids.length]
    const title = long(r, `Chore ${r}`)
    const points = 5 + (r % 4) * 5
    push(
      'Chore',
      choreRow(
        rootId,
        familyId,
        title,
        r % 9 === 0 ? `How to do chore ${r} ${marker}` : null,
        points,
        assignee,
        parent,
        day(base),
        'pending',
        'weekly',
        rootId,
        true,
        null,
        null,
        null,
        created,
      ),
    )
    const m = perRoot + (r < extra ? 1 : 0)
    const half = Math.floor(m / 2)
    let k = 0
    for (let w = -half; k < m; w++) {
      if (w === 0) continue
      const due = day(base + w * 7)
      const past = due.getTime() < anchorDay
      const status = past ? (k % 5 === 3 ? 'overdue' : k % 5 === 4 ? 'verified' : 'completed') : 'pending'
      const done = status === 'completed' || status === 'verified'
      const id = `${p}ch_${pad(r)}_${pad(k)}`
      push(
        'Chore',
        choreRow(
          id,
          familyId,
          title,
          null,
          points,
          assignee,
          parent,
          due,
          status,
          'once',
          rootId,
          false,
          done ? new Date(due.getTime() + 18 * HOUR) : null,
          status === 'verified' ? new Date(due.getTime() + 20 * HOUR) : null,
          status === 'verified' ? `Well done ${marker}` : null,
          created,
        ),
      )
      if (status === 'pending') choreIdsDue.push({ id, due: due.getTime() })
      k++
    }
  }
  choreIdsDue.sort((a, b) => a.due - b.due || (a.id < b.id ? -1 : 1))
  for (const { id } of choreIdsDue.slice(0, 50)) choreIds.push(id)

  // ---------- Ingredients (one pool per household; recipes reuse it) ----------
  const ingredientIds: string[] = []
  for (let g = 0; g < c.linesPerRecipe; g++) {
    const id = `${p}ing_${pad(g, 3)}`
    ingredientIds.push(id)
    push('Ingredient', {
      id,
      family_id: familyId,
      name: `${FOODS[g % FOODS.length]} ${g} ${marker}`,
      unit: UNITS[g % UNITS.length],
      section: ITEM_CATEGORIES[g % ITEM_CATEGORIES.length],
    })
  }

  // ---------- Inventory: active stock plus consume history ----------
  const inventoryItemIds: string[] = []
  const adjPerItem = Math.floor(c.adjustments / c.stock)
  const adjExtra = c.adjustments % c.stock
  for (let s = 0; s < c.stock; s++) {
    const id = `${p}inv_${pad(s, 5)}`
    if (inventoryItemIds.length < 50) inventoryItemIds.push(id)
    const n = adjPerItem + (s < adjExtra ? 1 : 0)
    // The seed shows up here: different seeds give different stock amounts.
    const amount = 1 + Math.floor(rand() * 5)
    // Adjustment q (0-based) happened n - q days ago; the last one set updated_at.
    const lastAdjustment = n > 0 ? at(-1 * DAY - (s % 24) * 60_000) : null
    const updated = lastAdjustment ?? at(-40 * DAY)
    push('InventoryItem', {
      id,
      family_id: familyId,
      name: long(s, `${FOODS[s % FOODS.length]} stock ${s}`),
      ingredient_id: s % 4 === 0 ? ingredientIds[s % ingredientIds.length] : null,
      amount,
      unit: UNITS[s % UNITS.length],
      location: INVENTORY_LOCATIONS[s % INVENTORY_LOCATIONS.length],
      // Past (expired), today and future expiry; 20% share the previous row's day.
      expires_on: day((tie(s) % 41) - 10),
      date_kind: s % 3 === 0 ? 'use_by' : 'best_before',
      category: INVENTORY_CATEGORIES[s % INVENTORY_CATEGORIES.length],
      purchased_on: day(-((s % 20) + 1)),
      opened_on: null,
      status: 'active',
      finished_at: null,
      added_by: people[s % 2].id,
      created_at: at(-45 * DAY),
      updated_at: updated,
    })
    for (let q = 0; q < n; q++) {
      const before = amount + (n - q)
      const when = q === n - 1 ? lastAdjustment! : at(-(n - q) * DAY - (s % 24) * 60_000)
      push('InventoryAdjustment', {
        id: `${p}adj_${pad(s, 5)}_${pad(q, 3)}`,
        family_id: familyId,
        item_id: id,
        kind: 'consume',
        amount_delta: -1,
        amount_before: before,
        amount_after: before - 1,
        status_before: 'active',
        status_after: 'active',
        actor_id: people[q % people.length].id,
        request_id: null,
        item_version: when.getTime(),
        created_at: when,
        undone_at: null,
        undone_by: null,
      })
    }
  }

  // ---------- Recipes and their ingredient lines ----------
  const recipeIds: string[] = []
  for (let r = 0; r < c.recipes; r++) {
    const id = `${p}rec_${pad(r)}`
    if (recipeIds.length < 50) recipeIds.push(id)
    push('Recipe', {
      id,
      family_id: familyId,
      title: long(r, `Recipe ${r}`),
      description: r % 2 === 0 ? `A family favourite, number ${r} ${marker}` : null,
      instructions: `1. Prep. 2. Cook. 3. Serve. ${marker}`,
      prep_time: 5 + (r % 6) * 5,
      cook_time: 10 + (r % 5) * 10,
      servings: 2 + (r % 5),
      favorite: r % 7 === 0,
      created_by: people[r % 2].id,
      created_at: at(-200 * DAY + tie(r) * HOUR),
      updated_at: at(-200 * DAY + tie(r) * HOUR),
    })
    for (let g = 0; g < c.linesPerRecipe; g++) {
      // Rotate through the pool so recipes use different first ingredients.
      const ingredient = ingredientIds[(g + r) % ingredientIds.length]
      push('RecipeIngredient', {
        id: `${p}ri_${pad(r)}_${pad(g, 3)}`,
        recipe_id: id,
        ingredient_id: ingredient,
        amount: 1 + ((g * 7 + r) % 9) / 2,
        unit: UNITS[g % UNITS.length],
        note: g % 5 === 0 ? `finely chopped ${marker}` : null,
      })
    }
  }

  // ---------- Projects: the first is the largest ----------
  const projectIds: string[] = []
  for (let j = 0; j < c.projects; j++) {
    const id = `${p}prj_${pad(j, 3)}`
    projectIds.push(id)
    push('Project', {
      id,
      family_id: familyId,
      name: long(j, `Project ${j}`),
      description: `Plan for project ${j} ${marker}`,
      status: j % 5 === 4 ? 'completed' : 'active',
      color: PROJECT_COLORS[j % PROJECT_COLORS.length],
      created_by: parent,
      created_at: at(-90 * DAY + j * HOUR),
      updated_at: at(-DAY + j * HOUR),
    })
    const tasks = j === 0 ? c.tasksInLargestProject : SMALL_PROJECT_TASKS
    for (let t = 0; t < tasks; t++) {
      push('ProjectTask', {
        id: `${p}pt_${pad(j, 3)}_${pad(t, 5)}`,
        project_id: id,
        title: long(t, `Task ${t}`),
        description: t % 4 === 1 ? `Details for task ${t} ${marker}` : null,
        completed: t % 3 === 0,
        assigned_to: t % 2 === 0 ? people[t % people.length].id : null,
        due_date: t % 3 === 2 ? null : day((tie(t) % 61) - 30),
        position: tie(t),
        created_at: at(-80 * DAY + tie(t) * 60_000),
        updated_at: at(-80 * DAY + tie(t) * 60_000),
      })
    }
  }

  // ---------- Notes, wishlist, notifications, audit ----------
  for (let n = 0; n < c.notes; n++) {
    const when = at(-(tie(n) % 300) * HOUR)
    push('PinnedNote', {
      id: `${p}note_${pad(n)}`,
      family_id: familyId,
      title: long(n, `Note ${n}`),
      body: `Remember item ${n}. ${marker}`,
      color: NOTE_COLORS[n % NOTE_COLORS.length],
      pinned: n % 4 !== 3,
      created_by: people[n % people.length].id,
      created_at: when,
      updated_at: when,
    })
  }
  for (let w = 0; w < c.wishlist; w++) {
    const status = WISHLIST_STATUSES[w % WISHLIST_STATUSES.length]
    const when = at(-(tie(w) % 200) * HOUR)
    push('WishlistItem', {
      id: `${p}wish_${pad(w)}`,
      family_id: familyId,
      requested_by: w % 2 === 0 ? accounts.teen.id : accounts.child.id,
      title: long(w, `Wish ${w}`),
      link: null,
      description: w % 3 === 0 ? `Why I want wish ${w} ${marker}` : null,
      approx_price: (w % 50) + 0.99,
      status,
      denied_reason: null,
      status_changed_at: status === 'idle' ? null : when,
      status_changed_by: status === 'idle' ? null : parent,
      created_at: when,
      updated_at: when,
    })
  }
  for (let n = 0; n < c.notifications; n++) {
    const type = NOTIFICATION_TYPES[n % NOTIFICATION_TYPES.length]
    push('Notification', {
      id: `${p}ntf_${pad(n)}`,
      user_id: people[n % people.length].id,
      title: long(n, `Notice ${n}`),
      message: `Something happened (${type} ${n}). ${marker}`,
      type,
      read: n % 3 !== 0,
      action_url: type === 'chore' ? '/dashboard/chores' : type === 'event' ? '/dashboard/calendar' : null,
      snoozed_until: null,
      created_at: at(-(tie(n) % 720) * HOUR),
    })
  }
  for (let a = 0; a < c.audit; a++) {
    const [action, targetType] = AUDIT_ACTIONS[a % AUDIT_ACTIONS.length]
    push('AuditLog', {
      id: `${p}aud_${pad(a)}`,
      family_id: familyId,
      actor_user_id: a % 2 === 0 ? parent : accounts.parent2.id,
      actor_kind: 'person',
      action,
      target_type: targetType,
      target_id: targetType === 'member' ? accounts.teen.id : null,
      summary: `Load history entry ${a} (${action}) ${marker}`,
      created_at: at(-(tie(a) % 2000) * HOUR),
    })
  }

  return {
    id: familyId,
    profile: spec.profile,
    sentinel: spec.sentinel,
    marker,
    accounts,
    listIds,
    sharedListId: listIds[0],
    choreIds,
    inventoryItemIds,
    recipeIds,
    projectIds,
  }
}

function choreRow(
  id: string,
  familyId: string,
  title: string,
  description: string | null,
  points: number,
  assignedTo: string,
  createdBy: string,
  due: Date,
  status: string,
  frequency: string,
  recurrenceId: string,
  isTemplate: boolean,
  completedAt: Date | null,
  verifiedAt: Date | null,
  verifiedNotes: string | null,
  created: Date,
): Row {
  return {
    id,
    family_id: familyId,
    title,
    description,
    points,
    assigned_to: assignedTo,
    due_date: due,
    status,
    frequency,
    difficulty: points >= 15 ? 'hard' : points >= 10 ? 'medium' : 'easy',
    verified_at: verifiedAt,
    verified_notes: verifiedNotes,
    completed_at: completedAt,
    created_at: created,
    created_by: createdBy,
    recurrence_id: recurrenceId,
    is_template: isTemplate,
  }
}

// ---------------------------------------------------------------------------
// SQL.

/**
 * One SQL literal. Strings are single-quoted with quotes doubled; null and
 * undefined are NULL; booleans are 1/0; Dates are Unix milliseconds (how the
 * app stores every D1 DateTime); plain objects and arrays are JSON text.
 */
export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Cannot write a non-finite number: ${value}`)
    return String(value)
  }
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) {
    const ms = value.getTime()
    if (Number.isNaN(ms)) throw new Error('Cannot write an invalid Date')
    return String(ms)
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text.includes('\u0000')) throw new Error('Cannot write a NUL character')
  return `'${text.replace(/'/g, "''")}'`
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`

/** UTF-8 byte length without Buffer (plain Node and the Worker both have no need for it). */
function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

export interface SqlOptions {
  rowsPerStatement?: number
  /** Start a new statement before one grows past this many bytes (D1 caps a statement at 100 KB). */
  maxStatementBytes?: number
}

/**
 * Multi-row INSERT statements for the dataset, parents first. Rows of one
 * statement share a column list; a row with different keys starts a new one.
 */
export function toSqlStatements(dataset: LoadDataset, options: SqlOptions = {}): string[] {
  const rowsPerStatement = options.rowsPerStatement ?? 100
  const maxBytes = options.maxStatementBytes ?? 90_000
  if (!Number.isInteger(rowsPerStatement) || rowsPerStatement < 1)
    throw new Error('rowsPerStatement must be a whole number >= 1')
  const statements: string[] = []
  for (const { table, rows } of dataset.tables) {
    let columns: string[] | null = null
    let signature = ''
    let head = ''
    let values: string[] = []
    let bytes = 0
    const flush = () => {
      if (values.length) statements.push(`${head}\n${values.join(',\n')};`)
      values = []
      bytes = 0
    }
    for (const row of rows) {
      const keys = Object.keys(row)
      const sig = keys.join('\u0001')
      if (sig !== signature) {
        flush()
        columns = keys
        signature = sig
        head = `INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(', ')}) VALUES`
      }
      const tuple = `(${columns!.map((k) => sqlLiteral(row[k])).join(', ')})`
      const size = utf8Length(tuple) + 2
      if (values.length >= rowsPerStatement || (values.length > 0 && utf8Length(head) + bytes + size > maxBytes))
        flush()
      values.push(tuple)
      bytes += size
    }
    flush()
  }
  return statements
}

/**
 * DELETE statements for every load-test row, children first. A row goes when
 * its id starts with `lt_`, or when it belongs to an `lt_` household or parent
 * row (so rows the app wrote for a load-test household during a run go too).
 * Nothing outside the load-test households is touched. The Family goes before
 * the User rows so its cascades clear any other household rows first.
 */
export function deleteSqlStatements(): string[] {
  const like = (column: string) => `${quoteIdent(column)} LIKE 'lt\\_%' ESCAPE '\\'`
  const order: LoadTable[] = [...LOAD_TABLES].reverse().filter((t) => t !== 'Family' && t !== 'User')
  const statements = order.map((table) => {
    const owner = OWNER_COLUMN[table]
    const where = owner === 'id' ? like('id') : `${like('id')} OR ${like(owner)}`
    return `DELETE FROM ${quoteIdent(table)} WHERE ${where};`
  })
  statements.push(`DELETE FROM "Family" WHERE ${like('id')};`)
  statements.push(`DELETE FROM "User" WHERE ${like('id')};`)
  return statements
}
