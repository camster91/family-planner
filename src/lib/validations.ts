import { z } from 'zod'
import { ROUTINE_ICON_KEYS, ROUTINE_NAME_MAX, ROUTINE_ORDER_MAX, normalizeRoutineName } from '@/lib/routine-icons'
import { parseDateOnly } from '@/lib/dates'
import { ROTATION_MAX, ROTATION_MIN } from '@/lib/chore-rotation-shared'
import { isListPrice } from '@/lib/paid-jobs'

// Auth
// Trimmed before the format check, so an autofilled trailing space does not
// fail a correct sign-in. The login route also matches the lower-cased form
// (new accounts are stored lower-cased; a phone keyboard capitalises the
// first letter).
export const loginSchema = z.object({
  email: z.string().trim().email('Invalid email format').max(255),
  password: z.string().min(1, 'Password is required').max(128),
})

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email format').max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(100),
  role: z.enum(['parent', 'child', 'teen']).default('parent'),
  inviteToken: z.string().length(64).optional(),
})

// Chores
// Picture routines (#272). `icon` is a key of the built-in set; `routine` a
// short label (empty clears); `routine_order` the step number. null clears.
const choreIconSchema = z.enum(ROUTINE_ICON_KEYS, { error: 'Choose a picture from the list' })
const choreRoutineSchema = z
  .string()
  .max(200, `Routine name must be ${ROUTINE_NAME_MAX} characters or fewer`)
  .transform((v) => normalizeRoutineName(v))
  .refine((v) => v === null || v.length <= ROUTINE_NAME_MAX, `Routine name must be ${ROUTINE_NAME_MAX} characters or fewer`)
const choreRoutineOrderSchema = z
  .number()
  .int('Step must be a whole number')
  .min(1, 'Step must be 1 or more')
  .max(ROUTINE_ORDER_MAX, `Step must be ${ROUTINE_ORDER_MAX} or less`)

// Take turns (O-39): the members of the caller's household who take turns,
// in order. Membership is checked in the route.
const choreRotationSchema = z
  .array(z.string().min(1).max(64))
  .min(ROTATION_MIN, `Pick at least ${ROTATION_MIN} people to take turns`)
  .max(ROTATION_MAX, `Pick at most ${ROTATION_MAX} people to take turns`)
  .refine((ids) => new Set(ids).size === ids.length, 'Pick each person only once')

const weeklyDaysSchema = z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one weekday').max(7).refine(days => new Set(days).size === days.length, 'Choose each weekday only once').transform(days => [...days].sort((a,b) => a-b))

export const createChoreSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    // The chore forms send null for an empty description.
    description: z.string().max(1000).trim().nullable().optional(),
    points: z.number().int().min(0).max(1000).default(10),
    // Optional only with `rotation`: the first person in the order takes the first one.
    assigned_to: z.string().min(1).optional(),
    due_date: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
    frequency: z.enum(['once', 'daily', 'weekly', 'monthly']).default('once'),
    weekly_days: weeklyDaysSchema.optional(),
    // An /api/upload result owned by the caller's family (D3); checked in the route.
    photo_url: z.string().max(500).nullable().optional(),
    icon: choreIconSchema.nullable().optional(),
    routine: choreRoutineSchema.nullable().optional(),
    routine_order: choreRoutineOrderSchema.nullable().optional(),
    // Take turns (O-39): repeating chores only. null or absent: no rotation.
    rotation: choreRotationSchema.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.weekly_days && v.frequency !== 'weekly') ctx.addIssue({ code: 'custom', path: ['weekly_days'], message: 'Weekdays require weekly frequency' })
    if (v.rotation && v.frequency === 'once') {
      ctx.addIssue({ code: 'custom', path: ['rotation'], message: 'Taking turns needs a chore that repeats' })
    }
    if (!v.rotation && !v.assigned_to) {
      ctx.addIssue({ code: 'custom', path: ['assigned_to'], message: 'Choose who does this chore' })
    }
  })

export const completeChoreSchema = z.object({
  choreId: z.string().min(1),
  // An /api/upload result owned by the caller's family (D3); checked in the route.
  photoUrl: z.string().max(500).nullable().optional(),
  // Offline replay preconditions (#162, OFFLINE_SYNC.md "chore.complete"):
  // what the person saw when they tapped. A queued tick is refused (409) when
  // the chore was reassigned or its completion state moved since (completed
  // and undone, or sent back by a parent), instead of completing it again.
  expected: z
    .object({
      assignedTo: z.string().min(1).max(64),
      completionEpoch: z.number().int().min(0).max(2147483647),
    })
    .strict()
    .optional(),
})

// Undo a completion (#268/#269): the chore goes back to pending.
export const uncompleteChoreSchema = z.object({
  choreId: z.string().min(1),
})

// A parent checks a completed chore. `decision` defaults to 'approve' so older
// clients that send only { choreId } keep working; 'reject' sends the chore
// back to the child (status 'pending') with the optional note as the reason.
export const verifyChoreSchema = z.object({
  choreId: z.string().min(1),
  decision: z.enum(['approve', 'reject']).default('approve'),
  verificationNotes: z.string().max(500).trim().optional(),
})

export const deleteChoreSchema = z.object({
  choreId: z.string().min(1),
})

// Events
// RRULE string (e.g. "FREQ=WEEKLY;BYDAY=MO") — consumed by the ICS feed.
// The charset is deliberately restricted (no CR/LF, colons beyond the optional
// RRULE: prefix) so an injected value cannot smuggle extra ICS lines into the
// calendar feed, which interpolates recurrence verbatim.
export const recurrenceSchema = z
  .string()
  .max(200)
  .trim()
  .refine((val) => /^(RRULE:)?[A-Za-z0-9;:=,.\-/]+$/.test(val), 'Invalid recurrence rule')
  .nullable()
  .optional()

// People an event is for (src/lib/event-participants.ts). Identity only: the
// server resolves names and colours from the current household.
export const eventParticipantsSchema = z
  .array(z.object({ kind: z.enum(['account', 'profile']), id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/) }).strict())
  .max(12)
  .refine((list) => new Set(list.map((p) => `${p.kind}:${p.id}`)).size === list.length, 'Each person can be chosen once')
  .optional()

// How an event repeats (src/lib/event-series.ts): a closed set, never an
// RRULE. `until` is the last local day, inclusive.
export const eventRepeatSchema = z.object({
  every: z.enum(['day', 'week', '2weeks', 'month', 'year']),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  time_zone: z.string().min(1).max(64).regex(/^[A-Za-z0-9_+\-/]+$/),
}).strict()
export const eventSeriesScopeSchema = z.enum(['this', 'following']).optional()

export const createEventSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(1000).trim().nullable().optional(),
  start_time: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid start time'),
  end_time: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid end time').optional(),
  location: z.string().max(200).trim().nullable().optional(),
  event_type: z.enum(['school', 'sports', 'appointment', 'family', 'work', 'other']).default('other'),
  recurrence: recurrenceSchema,
  participants: eventParticipantsSchema,
  repeat: eventRepeatSchema.optional(),
  // No time of day (src/lib/all-day.ts). Older clients omit it: a timed event.
  all_day: z.boolean().optional(),
})

// Family
export const createFamilySchema = z.object({
  name: z.string().trim().min(1).max(100),
})

export const updateFamilySchema = z.object({
  familyId: z.string().min(1),
  name: z.string().trim().min(1).max(100).optional(),
  // subscription_tier is deliberately absent: the plan is billing state, not
  // a household setting a parent can switch. A sent value is ignored.
})

export const deleteFamilySchema = z.object({
  familyId: z.string().min(1),
})

export const joinFamilySchema = z
  .object({
    inviteCode: z.string().min(8).max(64).trim().optional(),
    token: z.string().length(64).optional(),
  })
  .refine((data) => Boolean(data.token || data.inviteCode), {
    message: 'inviteCode or token is required',
  })

export const createEmailInviteSchema = z.object({
  // Trim before the format check (a pasted " a@b.com " is valid) and store the
  // lower-cased address, as registration does.
  email: z.string().trim().toLowerCase().email('Valid email is required').max(255),
  role: z.enum(['parent', 'teen', 'child']),
})

// Messages
export const sendMessageSchema = z.object({
  issued_at: z.string().datetime().optional(),
  content: z.string().trim().min(1).max(5000),
  type: z.enum(['text', 'image', 'voice', 'announcement']).default('text'),
  // Optional family pickup context. The route resolves this to a safe
  // projection; clients never submit or receive pickup location/notes here.
  pickup_id: z.string().trim().min(1).max(100).nullable().optional(),
  // Attachments are uploaded through /api/messages/attachments first. The
  // message write claims these household-owned draft ids atomically.
  attachment_ids: z.array(z.string().trim().min(1).max(100)).max(8).default([]),
  expected_user_id: z.string().min(1).max(128).optional(),
  expected_family_id: z.string().min(1).max(128).optional(),
  expected_generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).refine(value => [value.expected_user_id, value.expected_family_id, value.expected_generation].every(field => field === undefined) ||
  [value.expected_user_id, value.expected_family_id, value.expected_generation].every(field => field !== undefined), { message: 'Message owner context must be complete' })

// Rewards
export const createRewardSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(500).trim().optional(),
  cost: z.number().int().min(1).max(100000),
  icon: z.string().max(50).default('gift'),
})

export const claimRewardSchema = z.object({
  rewardId: z.string().min(1),
})

// Notifications
export const createNotificationSchema = z.object({
  userId: z.string().min(1),
  title: z.string().min(1).max(200),
  message: z.string().min(1).max(1000),
  type: z.enum(['chore', 'event', 'message', 'reward', 'system', 'achievement', 'streak']),
})

export const updateNotificationSchema = z.object({
  notificationId: z.string().min(1).optional(),
  markAll: z.boolean().optional(),
})

export const deleteNotificationSchema = z.object({
  notificationId: z.string().min(1).optional(),
  clearAll: z.boolean().optional(),
})

// Lists
export const createListSchema = z.object({
  image_url: z.string().max(200).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  // O-8 (ADR-0007): the UI no longer offers 'meal_plan' for new lists; meals
  // live in FamilyMeal. The server still accepts it so installed Android
  // bundles that show the old picker keep working until a version gate exists.
  type: z.enum(['grocery', 'todo', 'meal_plan', 'wishlist', 'shopping', 'custom']),
  // Accept null too (clients sometimes send null for optional fields); treat as undefined.
  description: z.union([z.string().max(500).trim(), z.null()]).transform(v => v ?? undefined).optional(),
})

const listItemAmount = z.number().finite().min(0).max(100000)
const listItemUnit = z.string().trim().min(1).max(32)

export const createListItemSchema = z.object({
  listId: z.string().min(1),
  content: z.string().trim().min(1).max(500),
  quantity: z.number().int().min(1).max(9999).default(1),
  category: z.string().max(100).trim().optional(),
  notes: z.string().max(500).trim().optional(),
  // Grocery provenance (ADR-0007, O-6). Optional; old clients never send them.
  // `ingredient_id` must be an Ingredient of the list's household (checked in the route).
  amount: listItemAmount.optional(),
  unit: listItemUnit.optional(),
  ingredient_id: z.string().min(1).max(128).optional(),
})

export const updateListItemSchema = z.object({
  itemId: z.string().min(1),
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  checked: z.boolean().optional(),
  content: z.string().trim().min(1).max(500).optional(),
  quantity: z.number().int().min(1).max(9999).optional(),
  category: z.string().max(100).trim().optional(),
  notes: z.string().max(500).trim().optional(),
  // null clears. `ingredient_id` is household-validated in src/lib/cloudflare/list-write.ts.
  amount: listItemAmount.nullable().optional(),
  unit: listItemUnit.nullable().optional(),
  ingredient_id: z.string().min(1).max(128).nullable().optional(),
})

// Chores (update)
// These fields are set only by dedicated endpoints:
//   - status, photo_verified, verified_at, verified_notes → POST /api/chores/verify (parent;
//     `decision: 'approve'` verifies, `decision: 'reject'` sends it back to pending)
//   - status (completed), photo_url, photo_verified (false) → POST /api/chores/complete (any member)
// Children/teens may NOT set them via PATCH.
export const updateChoreSchema = z.object({
  choreId: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  // null clears the description (the edit form sends null when emptied).
  description: z.string().max(1000).trim().nullable().optional(),
  points: z.number().int().min(0).max(1000).optional(),
  assigned_to: z.string().min(1).optional(),
  due_date: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date').optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  frequency: z.enum(['once', 'daily', 'weekly', 'monthly']).optional(),
  weekly_days: weeklyDaysSchema.optional(),
  // For a generated copy of a recurring series: apply `frequency` to the whole
  // series (O-33). Without it a copy's frequency is left alone.
  apply_to_series: z.boolean().optional(),
  // An /api/upload result owned by the caller's family (D3), or null to clear;
  // checked in the route.
  photo_url: z.string().max(500).nullable().optional(),
  // Picture routines (#272); null clears.
  icon: choreIconSchema.nullable().optional(),
  routine: choreRoutineSchema.nullable().optional(),
  routine_order: choreRoutineOrderSchema.nullable().optional(),
  // Take turns (O-39), for the whole series this chore belongs to; null
  // stops taking turns. Parent-only; repeating chores only (checked in the route).
  rotation: choreRotationSchema.nullable().optional(),
}).superRefine((v, ctx) => {
  if (v.weekly_days && v.frequency !== 'weekly') ctx.addIssue({ code: 'custom', path: ['weekly_days'], message: 'Weekdays require weekly frequency' })
})

// Events (update + delete)
export const updateEventSchema = z.object({
  eventId: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(1000).trim().nullable().optional(),
  start_time: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid start time').optional(),
  end_time: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid end time').optional(),
  location: z.string().max(200).trim().nullable().optional(),
  event_type: z.enum(['school', 'sports', 'appointment', 'family', 'work', 'other']).optional(),
  recurrence: recurrenceSchema,
  // Optional review precondition. It never supplies authority or replaces a rule.
  expected_recurrence: z.string().max(8192).optional(),
  // Absolute replacement of the people list; omitted leaves it unchanged.
  participants: eventParticipantsSchema,
  // 'this' (default) changes one event; 'following' changes this and later
  // repeats. `repeat` is only meaningful with 'following': a new repeat, or
  // null to stop repeating from this event on.
  series_scope: eventSeriesScopeSchema,
  repeat: eventRepeatSchema.nullable().optional(),
  // Omitted leaves the stored value. Turning it on names both ends of the day
  // range, so the stored times can never disagree with the flag.
  all_day: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.all_day === true && (value.start_time === undefined || value.end_time === undefined || !(Date.parse(value.end_time) > Date.parse(value.start_time))))
    ctx.addIssue({ code: 'custom', path: ['all_day'], message: 'An all-day event needs a start day and an end on or after it.' })
  if (value.repeat !== undefined && value.series_scope !== 'following')
    ctx.addIssue({ code: 'custom', path: ['repeat'], message: 'Changing how an event repeats applies to this and later events' })
  if (value.series_scope === 'following' && (value.recurrence !== undefined || value.expected_recurrence !== undefined))
    ctx.addIssue({ code: 'custom', path: ['series_scope'], message: 'A stored repeat rule cannot be changed together with later events' })
  if (value.expected_recurrence !== undefined && value.recurrence !== null)
    ctx.addIssue({ code: 'custom', path: ['expected_recurrence'], message: 'Repeat review only supports removing a rule' })
})

export const deleteEventSchema = z.object({
  eventId: z.string().min(1),
  series_scope: eventSeriesScopeSchema,
})

// Rewards (update + delete)
export const updateRewardSchema = z.object({
  rewardId: z.string().min(1),
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(500).trim().optional(),
  cost: z.number().int().min(1).max(100000).optional(),
  icon: z.string().max(50).optional(),
})

export const deleteRewardSchema = z.object({
  rewardId: z.string().min(1),
})

// Lists (delete)
export const deleteListSchema = z.object({
  listId: z.string().min(1),
})

// Messages (mark as read)
// Keep explicit read batches bounded so a single PATCH cannot force an
// unbounded database `IN` predicate. `markAll` remains the efficient path for
// the full household inbox; the explicit limit covers clients that mark
// selected rows from multiple pages at once.
export const MESSAGE_READ_IDS_MAX = 1000
export const markMessagesReadSchema = z.object({
  messageIds: z
    .array(z.string().min(1))
    .max(MESSAGE_READ_IDS_MAX, `messageIds must contain at most ${MESSAGE_READ_IDS_MAX} IDs`)
    .optional(),
  markAll: z.boolean().optional(),
})

// Auth (change password)
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
})

// Users
export const updateUserSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  // A string form must be digits (empty clears): "abc" or "1e9" used to reach
  // the database as NaN / out-of-range and answer 500.
  age: z
    .union([
      z.number().int().min(1).max(150),
      z
        .string()
        .trim()
        .refine((v) => v === '' || (/^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 150), 'Age must be between 1 and 150'),
      z.null(),
    ])
    .optional(),
})

// Money: at most 2 decimal places. The decimal check runs on the string form
// because float math is unreliable (19.99 * 100 is not 1999).
const TWO_DECIMALS = /^\d+(\.\d{1,2})?$/
const MAX_TRANSACTION_AMOUNT = 100_000_000
const MAX_ALLOWANCE_AMOUNT = 1_000_000

// Budget - Transactions
// Positive (the direction comes from `type`), at least 0.01, at most
// 2 decimal places, with an upper bound so totals stay meaningful.
const amountSchema = z
  .number()
  .finite()
  .refine((v) => v !== 0, 'Amount must not be zero')
  .refine((v) => v > 0, 'Amount must be positive')
  .refine((v) => v >= 0.01, 'Amount too small')
  .refine((v) => v <= MAX_TRANSACTION_AMOUNT, 'Amount too large')
  .refine((v) => TWO_DECIMALS.test(String(v)), 'Amount supports at most 2 decimal places')

export const createTransactionSchema = z.object({
  amount: amountSchema,
  type: z.enum(['income', 'expense']),
  category_id: z.string().min(1).optional().nullable(),
  description: z.string().max(500).trim().optional().nullable(),
  notes: z.string().max(2000).trim().optional().nullable(),
  date: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date').optional(),
  is_recurring: z.boolean().default(false),
  recurring_interval: z.enum(['weekly', 'biweekly', 'monthly']).optional().nullable(),
})

export const updateTransactionSchema = z.object({
  transactionId: z.string().min(1),
  amount: amountSchema.optional(),
  type: z.enum(['income', 'expense']).optional(),
  category_id: z.string().min(1).optional().nullable(),
  description: z.string().max(500).trim().optional().nullable(),
  notes: z.string().max(2000).trim().optional().nullable(),
  date: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date').optional(),
  is_recurring: z.boolean().optional(),
  recurring_interval: z.enum(['weekly', 'biweekly', 'monthly']).optional().nullable(),
})

export const deleteTransactionSchema = z.object({
  transactionId: z.string().min(1),
})

// Budget - Categories
export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
  icon: z.string().max(10).default('📦'),
  color: z.string().max(20).default('#6B7280'),
  type: z.enum(['income', 'expense']).default('expense'),
  budget_limit: z.number().min(0).optional().nullable(),
})

export const updateCategorySchema = z.object({
  categoryId: z.string().min(1),
  name: z.string().trim().min(1).max(100).optional(),
  icon: z.string().max(10).optional(),
  color: z.string().max(20).optional(),
  type: z.enum(['income', 'expense']).optional(),
  budget_limit: z.number().min(0).optional().nullable(),
})

export const deleteCategorySchema = z.object({
  categoryId: z.string().min(1),
})

// Projects
export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).trim().optional(),
  color: z.string().max(20).default('#3B82F6'),
  status: z.enum(['active', 'completed', 'archived']).default('active'),
})

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(1000).trim().optional(),
  color: z.string().max(20).optional(),
  status: z.enum(['active', 'completed', 'archived']).optional(),
})

// Project Tasks
export const createProjectTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(1000).trim().optional(),
  assigned_to: z.string().min(1).optional().nullable(),
  due_date: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date').optional().nullable(),
})

export const updateProjectTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(1000).trim().optional().nullable(),
  completed: z.boolean().optional(),
  assigned_to: z.string().min(1).optional().nullable(),
  due_date: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date').optional().nullable(),
  position: z.number().int().min(0).optional(),
})

// Shared: a string that parses to a real date (`new Date(x)` is not Invalid Date).
const validDateString = (message: string) =>
  z.string({ error: message }).refine((val) => !isNaN(Date.parse(val)), message)

// Anniversaries
const anniversaryType = z.enum(['birthday', 'anniversary', 'custom'], { error: 'Invalid type' })

export const createAnniversarySchema = z.object(
  {
    name: z
      .string({ error: (issue) => issue.input === undefined ? 'name, type, and date are required' : 'name must be a string' })
      .trim()
      .min(1, 'name, type, and date are required')
      .max(200),
    type: anniversaryType,
    date: validDateString('date must be a valid date'),
    notes: z.string({ error: 'notes must be a string' }).max(2000).nullable().optional(),
    person_id: z.string({ error: 'person_id must be a string' }).nullable().optional(),
  },
  { error: 'Request body must be a JSON object' }
)

export const updateAnniversarySchema = z.object(
  {
    name: z
      .string({ error: 'name must be a string' })
      .trim()
      .min(1, 'name cannot be empty')
      .max(200)
      .optional(),
    type: anniversaryType.optional(),
    date: validDateString('date must be a valid date').optional(),
    notes: z.string({ error: 'notes must be a string' }).max(2000).nullable().optional(),
    person_id: z.string({ error: 'person_id must be a string' }).nullable().optional(),
  },
  { error: 'Request body must be a JSON object' }
)

// Pickups
export const createPickupSchema = z.object(
  {
    title: z
      .string({ error: (issue) => issue.input === undefined ? 'title and pickup_time required' : 'title must be a string' })
      .trim()
      .min(1, 'title and pickup_time required')
      .max(200),
    location: z.string({ error: 'location must be a string' }).max(500).nullable().optional(),
    pickup_time: validDateString('pickup_time must be a valid date-time'),
    assigned_to: z.string({ error: 'assigned_to must be a string' }).nullable().optional(),
    notes: z.string({ error: 'notes must be a string' }).max(2000).nullable().optional(),
  },
  { error: 'Request body must be a JSON object' }
)

// Allowance
export const createAllowanceSchema = z.object(
  {
    to_user_id: z
      .string({ error: 'to_user_id and positive amount required' })
      .min(1, 'to_user_id and positive amount required'),
    amount: z
      .number({ error: 'to_user_id and positive amount required' })
      .finite('to_user_id and positive amount required')
      .positive('to_user_id and positive amount required')
      .max(MAX_ALLOWANCE_AMOUNT, 'Amount too large')
      .refine((v) => TWO_DECIMALS.test(String(v)), 'Amount supports at most 2 decimal places'),
    reason: z.string({ error: 'reason must be a string' }).max(500).nullable().optional(),
  },
  { error: 'Request body must be a JSON object' }
)

// Kids' paid jobs (allowance feature). Prices come only from the one shared
// price list (src/lib/paid-jobs.ts); money is whole cents CAD.
const paidJobTitle = z
  .string({ error: 'Give the job a name' })
  .trim()
  .min(1, 'Give the job a name')
  .max(120, 'Job names are 120 characters or fewer')
const listPriceCents = z
  .number({ error: 'Pick a price from the price list' })
  .int('Pick a price from the price list')
  .refine((value) => isListPrice(value), 'Pick a price from the price list')
const wholeCents = z.number({ error: 'Amounts are whole cents' }).int('Amounts are whole cents').min(0).max(10_000_000)

export const createPaidJobsSchema = z
  .object(
    {
      kid_id: z.string({ error: 'Pick a kid' }).min(1, 'Pick a kid').max(64),
      template: z
        .enum(['younger', 'older'], { error: 'Pick a starter set' })
        .optional(),
      jobs: z
        .array(z.object({ title: paidJobTitle, price_cents: listPriceCents }))
        .min(1, 'Add at least one job')
        .max(20, 'Add up to 20 jobs at a time')
        .optional(),
    },
    { error: 'Request body must be a JSON object' }
  )
  .refine((value) => (value.template === undefined) !== (value.jobs === undefined), 'Send either a starter set or jobs')

export const updatePaidJobSchema = z
  .object({ title: paidJobTitle.optional(), price_cents: listPriceCents.optional() }, { error: 'Request body must be a JSON object' })
  .refine((value) => value.title !== undefined || value.price_cents !== undefined, 'Nothing to change')

export const paydaySchema = z.object(
  {
    kid_id: z.string({ error: 'Pick a kid' }).min(1, 'Pick a kid').max(64),
    total_cents: wholeCents.min(1, 'Nothing to pay yet'),
    spend_cents: wholeCents,
    save_cents: wholeCents,
    share_cents: wholeCents,
  },
  { error: 'Request body must be a JSON object' }
)

export const paydaySettingsSchema = z.object(
  { payday_weekday: z.number({ error: 'Pick a day' }).int('Pick a day').min(0, 'Pick a day').max(6, 'Pick a day') },
  { error: 'Request body must be a JSON object' }
)

// Shared: a JSON object body. A null, array or primitive body is a 400.
const bodyObject = { error: 'Request body must be a JSON object' }

// Optional free text: a string or null.
// A web link the app will render as <a href>: only http(s), so a stored
// `javascript:` or `data:` URL can never run in the app's origin. "" clears.
const optionalHttpUrl = (field: string, max: number) =>
  z
    .string({ error: `${field} must be a string` })
    .trim()
    .max(max, `${field} must be ${max} characters or fewer`)
    .refine((v) => {
      if (v === '') return true
      try {
        const u = new URL(v)
        return u.protocol === 'http:' || u.protocol === 'https:'
      } catch {
        return false
      }
    }, `${field} must be a web address starting with http:// or https://`)
    .nullable()
    .optional()

const optionalText = (field: string, max: number) =>
  z
    .string({ error: `${field} must be a string` })
    .max(max, `${field} must be ${max} characters or fewer`)
    .nullable()
    .optional()

// Travel mode (family). Dates are date-only: `YYYY-MM-DD` (what the travel
// page sends) or, for older clients, a full ISO date-time whose UTC calendar
// day is kept. Both are stored as UTC midnight of that day; "" or null clears.
const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

export function parseTravelDate(value: string): Date | null {
  if (value.length > 40) return null
  const dayOnly = parseDateOnly(value)
  if (dayOnly) return dayOnly
  if (!ISO_DATE_TIME_RE.test(value)) return null
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return null
  return parseDateOnly(new Date(ms).toISOString().slice(0, 10))
}

const travelDate = (field: string) =>
  z
    .union([z.string(), z.null()], { error: `${field} must be a date (YYYY-MM-DD)` })
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined
      if (v === null || v.trim() === '') return null
      const date = parseTravelDate(v.trim())
      if (!date) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${field} must be a date (YYYY-MM-DD)` })
        return z.NEVER
      }
      return date
    })

export const updateTravelSchema = z
  .object(
    {
      travel_mode_active: z.boolean({ error: 'travel_mode_active must be true or false' }).optional(),
      travel_start_date: travelDate('travel_start_date'),
      travel_end_date: travelDate('travel_end_date'),
      travel_destination: z
        .string({ error: 'travel_destination must be a string' })
        .max(200, 'travel_destination must be 200 characters or fewer')
        .nullable()
        .optional()
        .transform((v) => (v === undefined ? undefined : v?.trim() || null)),
    },
    bodyObject
  )
  .refine(
    (d) => !d.travel_start_date || !d.travel_end_date || d.travel_end_date >= d.travel_start_date,
    'travel_end_date must be on or after travel_start_date'
  )

// Meals. `date`, `meal_type`, `recipe_id` and `servings` keep their checks in
// the routes (and src/lib/meal-recipe-link.ts); these cover the free fields.
export const createMealSchema = z.object(
  {
    recipe_name: optionalText('recipe_name', 200),
    notes: optionalText('notes', 2000),
    cook_id: z
      .string({ error: 'cook_id must be a string' })
      .max(128, 'cook_id must be a user id')
      .nullable()
      .optional(),
  },
  bodyObject
)

export const updateMealSchema = createMealSchema.extend({
  id: z
    .string({ error: (issue) => issue.input === undefined ? 'id is required' : 'id must be a string' })
    .min(1, 'id is required')
    .max(128, 'id must be a meal id'),
})

// Locations
export const createLocationSchema = z.object(
  {
    label: z
      .string({ error: (issue) => issue.input === undefined ? 'label required' : 'label must be a string' })
      .trim()
      .min(1, 'label required')
      .max(100, 'label must be 100 characters or fewer'),
    address: optionalText('address', 500),
  },
  bodyObject
)

// Sick days
export const createSickDaySchema = z.object(
  {
    person_id: z
      .string({ error: (issue) => issue.input === undefined ? 'person_id and severity required' : 'person_id must be a string' })
      .min(1, 'person_id and severity required')
      .max(128, 'person_id must be a user id'),
    severity: z.enum(['mild', 'moderate', 'severe'], {
      error: (issue) =>
        issue.input === undefined
          ? 'person_id and severity required'
          : 'severity must be one of: mild, moderate, severe',
    }),
    symptoms: optionalText('symptoms', 2000),
  },
  bodyObject
)

// Wishlist. approx_price must fit Decimal(10,2): 0 to 99,999,999.99, rounded
// to cents. The page sends a number or null; a numeric string is accepted too.
// "" and null clear.
export const WISHLIST_PRICE_MAX = 99999999.99
const wishlistPrice = z
  .union([z.number(), z.string(), z.null()], {
    error: 'approx_price must be a number',
  })
  .optional()
  .transform((v, ctx) => {
    if (v === undefined) return undefined
    if (v === null || (typeof v === 'string' && v.trim() === '')) return null
    if (typeof v === 'string' && !/^\d{1,12}(\.\d{1,12})?$/.test(v.trim())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'approx_price must be a number' })
      return z.NEVER
    }
    const n = Math.round(Number(v) * 100) / 100
    if (!Number.isFinite(n) || n < 0 || n > WISHLIST_PRICE_MAX) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'approx_price must be between 0 and 99,999,999.99' })
      return z.NEVER
    }
    return n
  })

export const createWishlistItemSchema = z.object(
  {
    title: z
      .string({ error: 'Title is required' })
      .trim()
      .min(1, 'Title is required')
      .max(200, 'Title must be 200 characters or fewer'),
    link: optionalHttpUrl('link', 2000),
    description: optionalText('description', 2000),
    approx_price: wishlistPrice,
  },
  bodyObject
)

export const updateWishlistItemSchema = createWishlistItemSchema.partial()

// Notifications (POST, parent-sent). `type` is checked against the
// notification policy table in the route.
const notificationField = (field: string, max: number) =>
  z
    .string({ error: (issue) => issue.input === undefined ? 'Missing required fields' : `${field} must be a string` })
    .min(1, 'Missing required fields')
    .max(max, `${field} must be ${max} characters or fewer`)

export const sendNotificationSchema = z.object(
  {
    userId: notificationField('userId', 128),
    title: notificationField('title', 200),
    message: notificationField('message', 1000),
    type: notificationField('type', 50),
  },
  bodyObject
)

// Emergency contacts. Optional text fields: "" or null clears (stored null).
const contactText = (field: string, max: number) =>
  optionalText(field, max).transform((v) => (v === undefined ? undefined : v || null))

const emergencyContactFields = {
  person_id: contactText('person_id', 128),
  person_name: z
    .string({ error: (issue) => issue.input === undefined ? 'person_name and relationship are required' : 'person_name must be a string' })
    .trim()
    .min(1, 'person_name and relationship are required')
    .max(200, 'person_name must be 200 characters or fewer'),
  relationship: z.enum(['self', 'child', 'spouse', 'parent', 'other'], {
    error: (issue) =>
      issue.input === undefined
        ? 'person_name and relationship are required'
        : 'Invalid relationship',
  }),
  blood_type: contactText('blood_type', 20),
  allergies: contactText('allergies', 2000),
  medications: contactText('medications', 2000),
  medical_conditions: contactText('medical_conditions', 2000),
  doctor_name: contactText('doctor_name', 200),
  doctor_phone: contactText('doctor_phone', 50),
  dentist_name: contactText('dentist_name', 200),
  dentist_phone: contactText('dentist_phone', 50),
  insurance_provider: contactText('insurance_provider', 200),
  insurance_id: contactText('insurance_id', 100),
  emergency_contact_name: contactText('emergency_contact_name', 200),
  emergency_contact_phone: contactText('emergency_contact_phone', 50),
  emergency_contact_relation: contactText('emergency_contact_relation', 100),
  notes: contactText('notes', 2000),
}

export const createEmergencyContactSchema = z.object(emergencyContactFields, bodyObject)

// PATCH: the same rules with every field optional. person_name and
// relationship cannot be cleared (NOT NULL); the other fields clear with "" or
// null.
export const updateEmergencyContactSchema = createEmergencyContactSchema.partial()

// Pinned notes. `color` is not type-checked here: an unknown colour has always
// fallen back to yellow in the route. `body` may be null (stored as "").
const noteTitle = z
  .string({ error: 'Title is required' })
  .trim()
  .min(1, 'Title is required')
  .max(200, 'Title must be 200 characters or fewer')
const noteBody = optionalText('body', 10000)

export const createNoteSchema = z.object({
  title: noteTitle, body: noteBody, color: z.unknown().optional(),
  expected_user_id: z.string().min(1).max(128).optional(),
  expected_family_id: z.string().min(1).max(128).optional(),
}, bodyObject).refine(value => (value.expected_user_id === undefined) === (value.expected_family_id === undefined), {
  message: 'Both note owner fields are required together',
})

export const updateNoteSchema = z.object(
  {
    expected_updated_at: z.string().datetime({ offset: true }).optional(),
    id: z
      .string({ error: 'Note ID is required' })
      .min(1, 'Note ID is required'),
    title: noteTitle.optional(),
    body: noteBody,
    color: z.unknown().optional(),
  },
  bodyObject
)

export const deleteNoteSchema = updateNoteSchema.pick({ id: true })

// Sitter handoffs. Free-text fields: a string or null (null, "" and blank
// clear to null in the route). The date-times keep the route's own checks and
// messages, so they pass through untyped here.
const handoffText = (field: string) => optionalText(field, 5000)

const handoffFields = {
  sitter_name: z
    .string({ error: 'Sitter name is required' })
    .trim()
    .min(1, 'Sitter name is required')
    .max(200, 'Sitter name must be 200 characters or fewer'),
  sitter_phone: optionalText('sitter_phone', 50),
  arrival_time: z.unknown().optional(),
  departure_time: z.unknown().optional(),
  kids_bedtimes: handoffText('kids_bedtimes'),
  where_snacks: handoffText('where_snacks'),
  pickup_authorized: handoffText('pickup_authorized'),
  code_words: handoffText('code_words'),
  pet_care: handoffText('pet_care'),
  emergency_notes: handoffText('emergency_notes'),
  house_notes: handoffText('house_notes'),
  general_notes: handoffText('general_notes'),
}

export const createHandoffSchema = z.object(handoffFields, bodyObject)

// PATCH: every field optional; sitter_name cannot be cleared (NOT NULL).
export const updateHandoffSchema = createHandoffSchema.partial()

// Wishlist status (parent only). A denial needs a non-blank reason.
export const WISHLIST_STATUSES = ['idle', 'on_the_way', 'received', 'denied'] as const

export const wishlistStatusSchema = z
  .object(
    {
      status: z.enum(WISHLIST_STATUSES, { error: 'Invalid status' }),
      denied_reason: optionalText('denied_reason', 500),
    },
    bodyObject
  )
  .refine((b) => b.status !== 'denied' || !!b.denied_reason?.trim(), {
    message: 'Denial reason required when denying',
  })
