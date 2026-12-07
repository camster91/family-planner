/**
 * Bounded offline mutation queue (#162). Contract, states and policy numbers:
 * docs/architecture/OFFLINE_SYNC.md.
 *
 * - Only actions in `QUEUEABLE_ACTIONS` can be queued. There is no generic
 *   "replay this request" path: each action has a fixed method, path, payload
 *   parser (which keeps ids and the desired state only) and version.
 * - Every operation carries its own idempotency key, generated once when it is
 *   queued and reused for every retry, so a retry after a lost response is
 *   replayed by the server instead of applied twice.
 * - States: pending -> syncing -> synced (removed), or failed / conflict,
 *   which stay visible until the person retries or discards them.
 * - Bounds: at most QUEUE_MAX_OPS operations; a pending operation older than
 *   QUEUE_MAX_AGE_MS stops being sent and becomes `failed` (EXPIRED).
 * - Retry: bounded exponential backoff with jitter, at most RETRY_MAX_ATTEMPTS
 *   sends; one drain at a time (single flight); an `online` event retries now.
 * - A 401 from the server is terminal: the whole queue is dropped.
 *
 * Storage, network, clock, randomness and timers are injected so the module
 * is unit-testable without a DOM (src/lib/__tests__/offline-queue.test.ts).
 * Browser wiring: src/lib/offline-queue-browser.ts.
 */
import { DEVICE_IDB_NAME, DEVICE_QUEUE_KEY } from '@/lib/device-storage'
import type { LegacyQueueDecision, LegacyQueuePreview } from '@/lib/legacy-queue-contract'

// ---------------------------------------------------------------------------
// Policy. Product policy numbers, documented in OFFLINE_SYNC.md; change them
// here and there together.

/** Version of the stored queue container. Unknown versions pause for compatible-client recovery. */
export const QUEUE_SCHEMA_VERSION = 1
/** Maximum operations kept (all states). Enqueueing beyond it is refused, never evicts. */
export const QUEUE_MAX_OPS = 50
/** A pending operation older than this is no longer sent automatically (24 h). */
export const QUEUE_MAX_AGE_MS = 24 * 60 * 60 * 1000
/**
 * A failed or conflicted operation older than this is dropped on load: the
 * server keeps idempotency records for 7 days, so an older retry could no
 * longer be de-duplicated.
 */
export const QUEUE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const RETRY_BASE_DELAY_MS = 1000
export const RETRY_MAX_DELAY_MS = 60 * 1000
/** Sends per operation (first try included) before it becomes `failed`. */
export const RETRY_MAX_ATTEMPTS = 8

// ---------------------------------------------------------------------------
// Allowlist.

export interface SetCheckedPayload {
  itemId: string
  checked: boolean
  /**
   * Device variant only (#274): the household member picked with "Who's this?"
   * on a shared tablet (SHARED_DEVICE.md O-5). Person operations never carry it.
   */
  actingMemberId?: string
}

export interface AddGroceryPayload {
  listId: string
  content: string
  actingMemberId: string
}

export interface PersonGroceryAddPayload {
  listId: string
  content: string
  /**
   * Optional whole-number quantity (2..9999) from a several-items add
   * ("2 bread, milk"). Absent means 1, so older stored operations and older
   * clients keep exactly the body they always sent.
   */
  quantity?: number
}

export interface ChoreCompletePayload {
  choreId: string
  /** The chore's assignee (`assigned_to`) when the person tapped. */
  assignedTo: string
  /** The chore's completion epoch (`preparation_epoch`) when the person tapped. */
  completionEpoch: number
}

interface ActionSpec<P> {
  /** Operation schema version for this action. Stored operations of another version are dropped. */
  version: number
  /** Which queue may hold it: a person's queue or the shared tablet's (#274). */
  namespace: QueueNamespace['kind']
  method: 'PATCH' | 'POST'
  /** Fixed path, or a fixed pattern filled with the payload's validated id. */
  path: string | ((payload: P) => string)
  /** Returns the minimal payload (ids and desired state only), or null when invalid. */
  parse(payload: unknown): P | null
  body(payload: P): Record<string, unknown>
  /** Operations on the same target supersede each other (latest intent wins). */
  target(payload: P, operationId: string): string
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The only actions that may be queued offline. Reviewed per OFFLINE_SYNC.md
 * "Offline mutation allowlist": non-destructive, explicit-state, no finance,
 * verification, account or re-authentication semantics. Adding one needs its
 * domain issue, an idempotent server route and an update to that document.
 */
export const QUEUEABLE_ACTIONS = {
  'list-item.grocery-add': {
    version: 1,
    namespace: 'person',
    method: 'POST',
    path: '/api/lists/items/grocery-add',
    parse(payload: unknown): PersonGroceryAddPayload | null {
      if (!isRecord(payload)) return null
      const { listId, content, quantity } = payload
      if (typeof listId !== 'string' || !ID_PATTERN.test(listId)) return null
      if (typeof content !== 'string' || !content.trim() || content.trim().length > 500) return null
      if (quantity !== undefined && (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 9999)) return null
      return quantity !== undefined && quantity > 1
        ? { listId, content: content.trim(), quantity }
        : { listId, content: content.trim() }
    },
    body: (p: PersonGroceryAddPayload) =>
      p.quantity !== undefined && p.quantity > 1
        ? { listId: p.listId, content: p.content, quantity: p.quantity }
        : { listId: p.listId, content: p.content },
    target: (_p: PersonGroceryAddPayload, operationId: string) => `list-add:${operationId}`,
  } satisfies ActionSpec<PersonGroceryAddPayload>,
  /** Tick or untick a list item (grocery list proof action). Explicit state, not a toggle. */
  'list-item.set-checked': {
    version: 1,
    namespace: 'person',
    method: 'PATCH',
    path: '/api/lists/items/update',
    parse(payload: unknown): SetCheckedPayload | null {
      if (!isRecord(payload)) return null
      const { itemId, checked } = payload
      if (typeof itemId !== 'string' || !ID_PATTERN.test(itemId) || typeof checked !== 'boolean') return null
      return { itemId, checked }
    },
    body: (p: SetCheckedPayload) => ({ itemId: p.itemId, checked: p.checked }),
    target: (p: SetCheckedPayload) => `list-item:${p.itemId}`,
  } satisfies ActionSpec<SetCheckedPayload>,
  /** Grocery-only create, fixed minimal body, live reauthorization on replay (#135). */
  'device.list-item.add': {
    version: 1,
    namespace: 'device',
    method: 'POST',
    path: (p: AddGroceryPayload) => `/api/device/lists/${encodeURIComponent(p.listId)}/items`,
    parse(payload: unknown): AddGroceryPayload | null {
      if (!isRecord(payload)) return null
      const { listId, content, actingMemberId } = payload
      if (typeof listId !== 'string' || !ID_PATTERN.test(listId)) return null
      if (typeof actingMemberId !== 'string' || !ID_PATTERN.test(actingMemberId)) return null
      if (typeof content !== 'string' || !content.trim() || content.trim().length > 200) return null
      return { listId, content: content.trim(), actingMemberId }
    },
    body: (p: AddGroceryPayload) => ({ content: p.content, actingMemberId: p.actingMemberId }),
    // Separate explicit adds are separate intents, even when their text matches.
    target: (_p: AddGroceryPayload, operationId: string) => `list-add:${operationId}`,
  } satisfies ActionSpec<AddGroceryPayload>,
  /**
   * Shared tablet grocery tick/untick (#274, SHARED_DEVICE.md §9.2): the same
   * explicit desired state, sent to the device route with the member picked
   * with "Who's this?". Only the device queue (`fp-device:v1:queue`, purged
   * with the rest of the tablet's storage) may hold it.
   */
  'device.list-item.set-checked': {
    version: 1,
    namespace: 'device',
    method: 'PATCH',
    path: (p: SetCheckedPayload) => `/api/device/lists/items/${encodeURIComponent(p.itemId)}`,
    parse(payload: unknown): SetCheckedPayload | null {
      if (!isRecord(payload)) return null
      const { itemId, checked, actingMemberId } = payload
      if (typeof itemId !== 'string' || !ID_PATTERN.test(itemId) || typeof checked !== 'boolean') return null
      if (typeof actingMemberId !== 'string' || !ID_PATTERN.test(actingMemberId)) return null
      return { itemId, checked, actingMemberId }
    },
    body: (p: SetCheckedPayload) => ({ checked: p.checked, actingMemberId: p.actingMemberId }),
    target: (p: SetCheckedPayload) => `list-item:${p.itemId}`,
  } satisfies ActionSpec<SetCheckedPayload>,
  /**
   * Mark one's chore done (kid home, owner approval 2026-12). One-way and
   * explicit: there is no queued undo. The body carries what the person saw,
   * so a replay after a reassignment, an Undo or a parent's send-back is
   * refused (409, final) instead of completing it again; a retry after a
   * lost response replays the stored receipt (POST /api/chores/complete).
   */
  'chore.complete': {
    version: 1,
    namespace: 'person',
    method: 'POST',
    path: '/api/chores/complete',
    parse(payload: unknown): ChoreCompletePayload | null {
      if (!isRecord(payload)) return null
      const { choreId, assignedTo, completionEpoch } = payload
      if (typeof choreId !== 'string' || !ID_PATTERN.test(choreId)) return null
      if (typeof assignedTo !== 'string' || !ID_PATTERN.test(assignedTo)) return null
      if (typeof completionEpoch !== 'number' || !Number.isSafeInteger(completionEpoch) || completionEpoch < 0 || completionEpoch > 2147483647) return null
      return { choreId, assignedTo, completionEpoch }
    },
    body: (p: ChoreCompletePayload) => ({ choreId: p.choreId, expected: { assignedTo: p.assignedTo, completionEpoch: p.completionEpoch } }),
    target: (p: ChoreCompletePayload) => `chore:${p.choreId}`,
  } satisfies ActionSpec<ChoreCompletePayload>,
} as const

export type QueueableAction = keyof typeof QUEUEABLE_ACTIONS
type PayloadOf<A extends QueueableAction> = NonNullable<ReturnType<(typeof QUEUEABLE_ACTIONS)[A]['parse']>>

export function isQueueableAction(action: unknown): action is QueueableAction {
  return typeof action === 'string' && Object.prototype.hasOwnProperty.call(QUEUEABLE_ACTIONS, action)
}

function specOf(action: QueueableAction): ActionSpec<any> {
  return QUEUEABLE_ACTIONS[action] as ActionSpec<any>
}

// ---------------------------------------------------------------------------
// Types.

export type QueueState = 'pending' | 'syncing' | 'synced' | 'failed' | 'conflict'

interface QueuedOperationBase {
  /** Also the Idempotency-Key sent with every attempt. */
  id: string
  /** Operation schema version (the action spec's `version`). */
  v: number
  target: string
  /** Client clock, epoch ms. UX and max age only; never used for server ordering. */
  createdAt: number
  state: QueueState
  attempts: number
  nextAttemptAt: number
  /** Machine code of the last failure (never server text or item content). */
  lastError?: string
}

export type QueuedOperation = {
  [A in QueueableAction]: QueuedOperationBase & { action: A; payload: PayloadOf<A> }
}[QueueableAction]
export type CheckedQueuedOperation = Extract<QueuedOperation, { action: 'list-item.set-checked' | 'device.list-item.set-checked' }>
export type AddGroceryOperation = Extract<QueuedOperation, { action: 'device.list-item.add' }>
export type PersonGroceryAddOperation = Extract<QueuedOperation, { action: 'list-item.grocery-add' }>
export function isCheckedOperation(op: QueuedOperation): op is CheckedQueuedOperation {
  return op.action === 'list-item.set-checked' || op.action === 'device.list-item.set-checked'
}
export type ChoreCompleteOperation = Extract<QueuedOperation, { action: 'chore.complete' }>
export function isChoreCompleteOperation(op: QueuedOperation): op is ChoreCompleteOperation {
  return op.action === 'chore.complete'
}

export type QueueErrorCode = 'NOT_QUEUEABLE' | 'INVALID_PAYLOAD' | 'QUEUE_FULL' | 'COMPATIBLE_CLIENT_REQUIRED' | 'STORAGE_UNAVAILABLE'

export class QueueError extends Error {
  readonly code: QueueErrorCode
  constructor(code: QueueErrorCode) {
    super(code)
    this.name = 'QueueError'
    this.code = code
  }
}

export interface QueueStore {
  read(): Promise<string | null>
  write(value: string): Promise<void>
  remove(): Promise<void>
  /** Stable lane token for wrappers around the same persisted namespace. */
  persistenceLane?: object
  /** Content-free recovery reason; optional for custom/legacy stores. */
  failureReason?: () => 'UNAVAILABLE' | 'OWNER_CHANGED' | 'UPDATE_REQUIRED' | 'DIVERGENT' | null
  matchesOwner?: (owner: unknown) => boolean
  usesOwnerRecovery?: () => boolean
  holdsReview?: (id: string) => boolean
  resolveReview?: (id: string) => void
  legacyRecoveryAvailable?: () => boolean
  previewLegacy?: () => Promise<LegacyQueuePreview>
  migrateLegacy?: (decision: LegacyQueueDecision) => Promise<void>
}

export interface SendRequest {
  method: string
  path: string
  body: Record<string, unknown>
  idempotencyKey: string
  /** Private continuity proof supplied by the storage adapter, never persisted in an operation. */
  ownerScope?: string
}

/** Resolve with the HTTP outcome; reject only when the network failed. */
export type SendFn = (request: SendRequest) => Promise<{ status: number; body: unknown }>

export interface OfflineQueueDeps {
  /**
   * Which actions this queue accepts (default `person`). A stored operation of
   * the other namespace is dropped on load and enqueueing one is refused.
   */
  namespace?: QueueNamespace['kind']
  store: QueueStore
  send: SendFn
  now: () => number
  random: () => number
  newKey: () => string
  isOnline: () => boolean
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
}

export interface LoadReport {
  /** Operations that could not be kept (corrupt, unknown version, too old, over the limit). */
  dropped: number
}

/** Content-free, page-session support metrics. Never persisted or transmitted by the queue. */
export interface QueueDiagnostics {
  version: 1
  depth: number
  states: { pending: number; syncing: number; failed: number; conflict: number }
  durable: boolean
  dropped: number
  replay: { attempts: number; completed: number; successes: number; failures: number; conflicts: number }
  /** Fractions of completed sends, null when no send has completed. Conflicts are also failures. */
  rates: { success: number | null; failure: number | null; conflict: number | null }
}

export type QueueEvent =
  | { type: 'change' }
  | { type: 'synced'; op: QueuedOperation; body: unknown }
  | { type: 'auth-lost' }
  | { type: 'dropped'; count: number }

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests).

/** Equal-jitter exponential backoff, capped at RETRY_MAX_DELAY_MS. `attempts` >= 1. */
export function backoffDelay(attempts: number, random: number): number {
  const exp = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1))
  const r = Math.min(1, Math.max(0, random))
  return Math.round(exp / 2 + (r * exp) / 2)
}

export type Outcome =
  | { kind: 'synced' }
  | { kind: 'retry'; code: string }
  | { kind: 'failed'; code: string }
  | { kind: 'conflict'; code: string }
  | { kind: 'auth'; code: string }

function errorCode(body: unknown): string | null {
  if (!isRecord(body)) return null
  const err = body.error
  if (isRecord(err) && typeof err.code === 'string') return err.code
  return null
}

/** How the queue treats an HTTP status (OFFLINE_SYNC.md "Retry"). */
export function classifyResponse(status: number, body: unknown): Outcome {
  const code = errorCode(body)
  if (status >= 200 && status < 300) return { kind: 'synced' }
  if (status === 401) return { kind: 'auth', code: code ?? 'UNAUTHORIZED' }
  if (status === 409 && code === 'IDEMPOTENCY_IN_PROGRESS') return { kind: 'retry', code }
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { kind: 'retry', code: `HTTP_${status}` }
  if (status === 404) return { kind: 'conflict', code: 'NOT_FOUND' }
  if (status === 409) return { kind: 'conflict', code: code ?? 'CONFLICT' }
  if (status === 422 && code === 'IDEMPOTENCY_KEY_REUSED') return { kind: 'failed', code }
  if (status === 403) return { kind: 'failed', code: 'FORBIDDEN' }
  return { kind: 'failed', code: `HTTP_${status}` }
}

const STATES = new Set<QueueState>(['pending', 'syncing', 'synced', 'failed', 'conflict'])
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

function reviveOperation(raw: unknown, namespace: QueueNamespace['kind']): QueuedOperation | null {
  if (!isRecord(raw)) return null
  const { id, action, v, payload, createdAt, state, attempts, nextAttemptAt, lastError } = raw
  if (typeof id !== 'string' || !KEY_PATTERN.test(id)) return null
  if (!isQueueableAction(action)) return null
  const spec = specOf(action)
  if (spec.namespace !== namespace) return null
  if (v !== spec.version) return null
  const parsed = spec.parse(payload)
  if (!parsed) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (typeof state !== 'string' || !STATES.has(state as QueueState) || state === 'synced') return null
  return {
    id,
    action,
    v: spec.version,
    target: spec.target(parsed, id),
    payload: parsed,
    createdAt,
    // A send that was in flight when the app died is retried with the same key.
    state: state === 'syncing' ? 'pending' : (state as QueueState),
    attempts: typeof attempts === 'number' && attempts >= 0 ? Math.floor(attempts) : 0,
    nextAttemptAt: typeof nextAttemptAt === 'number' && Number.isFinite(nextAttemptAt) ? nextAttemptAt : 0,
    lastError: typeof lastError === 'string' && /^[A-Z0-9_]{1,40}$/.test(lastError) ? lastError : undefined,
  }
}

/** Parse a stored container. Anything unreadable counts as dropped. */
export function parseStoredQueue(
  text: string | null,
  namespace: QueueNamespace['kind'] = 'person'
): { ops: QueuedOperation[]; dropped: number } {
  if (text === null) return { ops: [], dropped: 0 }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ops: [], dropped: 1 }
  }
  if (!isRecord(data) || !Array.isArray(data.ops)) return { ops: [], dropped: 1 }
  if (data.v !== QUEUE_SCHEMA_VERSION) return { ops: [], dropped: Math.max(1, data.ops.length) }
  const ops: QueuedOperation[] = []
  let dropped = 0
  const seen = new Set<string>()
  for (const raw of data.ops) {
    const op = reviveOperation(raw, namespace)
    if (!op || seen.has(op.id) || ops.length >= QUEUE_MAX_OPS) {
      dropped++
      continue
    }
    seen.add(op.id)
    ops.push(op)
  }
  return { ops, dropped }
}

export function serializeQueue(ops: QueuedOperation[]): string {
  return JSON.stringify({ v: QUEUE_SCHEMA_VERSION, ops })
}

/**
 * Keep an unfamiliar stored protocol untouched for a compatible client. This
 * is not validation or permission to replay it. A mixed container is paused
 * in full, so writing known operations cannot erase the unknown ones.
 */
export function requiresCompatibleQueueClient(text: string | null, namespace: QueueNamespace['kind'] = 'person'): boolean {
  if (text === null) return false
  let data: unknown
  try { data = JSON.parse(text) } catch { return false }
  if (!isRecord(data)) return false
  if (typeof data.v !== 'number' || !Number.isSafeInteger(data.v) || data.v < 1) return false
  if (data.v !== QUEUE_SCHEMA_VERSION) return true
  // A future container may change the operation field name or envelope shape.
  // Its positive version is enough to quarantine it before the v1 parser can
  // classify the missing `ops` field as corrupt and overwrite it.
  if (!Array.isArray(data.ops)) return false
  return data.ops.some(raw => {
    if (!isRecord(raw) || typeof raw.action !== 'string' || typeof raw.v !== 'number' || !Number.isSafeInteger(raw.v) || raw.v < 1) return false
    if (!isQueueableAction(raw.action)) return true
    const spec = specOf(raw.action)
    // Foreign-scope operations retain the existing refusal/drop policy.
    return spec.namespace === namespace && raw.v !== spec.version
  })
}

// ---------------------------------------------------------------------------
// The queue.

export type OfflineQueue = ReturnType<typeof createOfflineQueue>

// Queue instances can be retired and recreated around a browser purge. Share
// the mutation lane for the same store object so an abandoned queue's cleanup
// cannot delete bytes written by its replacement.
const persistenceLanes = new WeakMap<object, Promise<void>>()

export function createOfflineQueue(deps: OfflineQueueDeps) {
  const namespace = deps.namespace ?? 'person'
  let ops: QueuedOperation[] = []
  let compatibleClientRequired = false
  let storageReadError = false
  let storageReadRetry: Promise<void> | null = null
  let storageReadGeneration = 0
  let persistenceGeneration = 0
  let persistenceTail: Promise<void> = Promise.resolve()
  let purging = false
  let purgeInProgress: Promise<void> | null = null
  let draining: Promise<void> | null = null
  let timer: unknown = null
  let disposed = false
  const listeners = new Set<(event: QueueEvent) => void>()
  let loadReport: LoadReport = { dropped: 0 }
  /** False while the last write to storage failed (see `persist`). */
  let durable = true
  let diagnosticGeneration = 0
  let counters = { attempts: 0, completed: 0, successes: 0, failures: 0, conflicts: 0, dropped: 0 }
  const increment = (key: keyof typeof counters, count = 1) => {
    if (disposed) return
    counters[key] = Math.min(Number.MAX_SAFE_INTEGER, counters[key] + count)
  }
  const resetDiagnostics = () => {
    diagnosticGeneration++
    counters = { attempts: 0, completed: 0, successes: 0, failures: 0, conflicts: 0, dropped: 0 }
  }
  function diagnostics(): QueueDiagnostics {
    const states = { pending: 0, syncing: 0, failed: 0, conflict: 0 }
    if (!disposed) for (const op of ops) if (op.state !== 'synced') states[op.state]++
    const { attempts, completed, successes, failures, conflicts, dropped } = counters
    return {
      version: 1,
      depth: Object.values(states).reduce((a, b) => a + b, 0),
      states,
      durable: disposed ? true : durable && !storageReadError,
      dropped,
      replay: { attempts, completed, successes, failures, conflicts },
      rates: {
        success: completed ? successes / completed : null,
        failure: completed ? failures / completed : null,
        conflict: completed ? conflicts / completed : null,
      },
    }
  }

  const emit = (event: QueueEvent) => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(event)
      } catch {
        // A UI listener must never break the queue.
      }
    }
  }

  type PersistenceResult = 'success' | 'failed' | 'skipped'

  /**
   * Storage writes and removals share one lane. A generation change fences
   * mutations that have not started yet; a purge is queued behind any write
   * already in flight, so its remove is the last operation that can reach the
   * store. The lane always settles, even when a store rejects.
   */
  function enqueuePersistenceMutation(
    generation: number,
    mutation: () => Promise<void>,
    options: { force?: boolean } = {}
  ): Promise<PersistenceResult> {
    const lane = deps.store.persistenceLane ?? deps.store
    const previous = persistenceLanes.get(lane) ?? persistenceTail
    const task = previous.then(async (): Promise<PersistenceResult> => {
      if (!options.force && (disposed || purging || storageReadError || generation !== persistenceGeneration)) return 'skipped'
      try {
        await mutation()
        return 'success'
      } catch {
        return 'failed'
      }
    })
    persistenceTail = task.then(() => undefined, () => undefined)
    persistenceLanes.set(lane, persistenceTail)
    return task
  }

  function waitForPersistenceLane(): Promise<void> {
    const lane = deps.store.persistenceLane ?? deps.store
    return persistenceLanes.get(lane) ?? Promise.resolve()
  }

  /**
   * Write the queue through. Returns false when storage refused the write
   * (quota, eviction, blocked WebView storage): the operations then live only
   * in this page's memory, `isDurable()` turns false and a `change` event lets
   * the UI say so. The next successful write makes it durable again.
   */
  async function persist(): Promise<boolean> {
    // A disposed queue never writes again: after a device purge its storage was
    // deleted on purpose, and writing would recreate it with the old ids (#274).
    if (disposed || purging || compatibleClientRequired || storageReadError) return false
    const generation = persistenceGeneration
    const result = await enqueuePersistenceMutation(generation, async () => {
      const removing = ops.length === 0
      try {
        if (removing) await deps.store.remove()
        else await deps.store.write(serializeQueue(ops))
      } catch (error) {
        // A failed removal after a successful send, or an uncertain cleanup
        // after a successful fallback write, leaves persisted work unknown.
        if (removing || isStorageCleanupError(error)) storageReadError = true
        throw error
      }
    })
    if (result === 'skipped') return false
    const ok = result === 'success'
    if (ok !== durable) {
      durable = ok
      emit({ type: 'change' })
    }
    return ok
  }

  /** Age rules (OFFLINE_SYNC.md). Returns how many operations were dropped. */
  function applyAgeRules(now: number): { changed: boolean; dropped: number } {
    let changed = false
    let dropped = 0
    const kept: QueuedOperation[] = []
    for (const op of ops) {
      // A recovered active journal cannot prove whether its former runtime
      // retired it unsuccessfully. Retain it for deliberate per-item review;
      // do not age/drop it before the person has seen the recovery state.
      if (op.lastError === 'QUEUE_REVIEW_REQUIRED' || op.lastError === 'ORIGINAL_DEVICE_REQUIRED' || deps.store.holdsReview?.(op.id)) { kept.push(op); continue }
      const age = now - op.createdAt
      if ((op.state === 'failed' || op.state === 'conflict') && age > QUEUE_RETENTION_MS) {
        dropped++
        changed = true
        continue
      }
      if (op.state === 'pending' && age > QUEUE_MAX_AGE_MS) {
        op.state = 'failed'
        op.lastError = 'EXPIRED'
        changed = true
      }
      kept.push(op)
    }
    ops = kept
    return { changed, dropped }
  }

  async function loadStoredText(text: string | null, generation?: number): Promise<void> {
    if (disposed || (generation !== undefined && generation !== storageReadGeneration)) return
    storageReadError = false
    if (requiresCompatibleQueueClient(text, namespace)) {
      compatibleClientRequired = true
      // Do not parse, rewrite, age, send or expose unfamiliar payloads.
      emit({ type: 'change' })
      return
    }
    compatibleClientRequired = false
    const parsed = parseStoredQueue(text, namespace)
    ops = parsed.ops
    const aged = applyAgeRules(deps.now())
    loadReport = { dropped: parsed.dropped + aged.dropped }
    increment('dropped', loadReport.dropped)
    if (parsed.dropped > 0 || aged.changed || (text !== null && ops.some((o) => o.state === 'pending'))) {
      await persist()
      if (disposed || (generation !== undefined && generation !== storageReadGeneration)) return
    }
    if (loadReport.dropped > 0) emit({ type: 'dropped', count: loadReport.dropped })
    emit({ type: 'change' })
  }

  const ready: Promise<void> = (async () => {
    const generation = storageReadGeneration
    try {
      await waitForPersistenceLane()
      if (disposed || generation !== storageReadGeneration) return
      const text = await deps.store.read()
      return loadStoredText(text, generation)
    } catch {
      if (disposed || generation !== storageReadGeneration) return
      storageReadError = true
      emit({ type: 'change' })
    }
  })()

  function assertStorageReadable(): void {
    if (purging || (storageReadError && !compatibleClientRequired)) throw new QueueError('STORAGE_UNAVAILABLE')
  }

  async function retryStorageRead(): Promise<void> {
    await ready
    if (disposed || purging || !storageReadError) return
    if (!storageReadRetry) {
      const generation = storageReadGeneration
      storageReadRetry = (async () => {
        try {
          await waitForPersistenceLane()
          if (disposed || purging || generation !== storageReadGeneration) return
          const text = await deps.store.read()
          if (disposed || generation !== storageReadGeneration) return
          await loadStoredText(text, generation)
          if (!disposed && generation === storageReadGeneration && !storageReadError && !compatibleClientRequired) await drain()
        } catch {
          if (!disposed) {
            storageReadError = true
            emit({ type: 'change' })
          }
        } finally {
          storageReadRetry = null
        }
      })()
    }
    await storageReadRetry
  }

  async function previewLegacy(): Promise<LegacyQueuePreview> {
    await ready
    const generation = persistenceGeneration
    await waitForPersistenceLane()
    if (disposed || purging || generation !== persistenceGeneration || !deps.store.previewLegacy) throw new QueueError('STORAGE_UNAVAILABLE')
    return deps.store.previewLegacy()
  }

  async function migrateLegacy(decision: LegacyQueueDecision): Promise<void> {
    await ready
    if (disposed || purging || !deps.store.migrateLegacy) throw new QueueError('STORAGE_UNAVAILABLE')
    const generation = persistenceGeneration
    let failure: unknown
    const result = await enqueuePersistenceMutation(generation, async () => {
      if (disposed || purging || generation !== persistenceGeneration) throw new QueueError('STORAGE_UNAVAILABLE')
      try { await deps.store.migrateLegacy!(decision) } catch (error) { failure = error; throw error }
    }, { force: true })
    storageReadError = true
    emit({ type: 'change' })
    if (result !== 'success') throw failure ?? new QueueError('STORAGE_UNAVAILABLE')
    await retryStorageRead()
    if (storageReadError) throw new QueueError('STORAGE_UNAVAILABLE')
  }

  function snapshot(): QueuedOperation[] {
    return ops.map((o) => ({ ...o, payload: { ...o.payload } } as QueuedOperation))
  }

  function schedule() {
    if (timer !== null) {
      deps.clearTimer(timer)
      timer = null
    }
    // Offline: no timers at all. The `online` event (handleOnline) resumes the
    // drain, so an outage never spins a zero-delay retry loop.
    if (disposed || purging || storageReadError || compatibleClientRequired || !deps.isOnline()) return
    const waiting = ops.filter((o) => o.state === 'pending')
    if (waiting.length === 0) return
    const next = Math.min(...waiting.map((o) => o.nextAttemptAt))
    timer = deps.setTimer(() => {
      timer = null
      void drain()
    }, Math.max(0, next - deps.now()))
  }

  /** Newest intent for a target wins: drop an older, not-in-flight operation for it. */
  function supersede(target: string, keep: QueuedOperation) {
    ops = ops.filter((o) => o === keep || o.target !== target || o.state === 'syncing')
  }

  function hasNewerForTarget(op: QueuedOperation): boolean {
    const idx = ops.indexOf(op)
    return ops.some((o, i) => i > idx && o.target === op.target)
  }

  /**
   * Queue a change. `durable: false` means storage refused the write: the
   * change is queued for this page only and is lost if the page closes.
   */
  async function enqueue<A extends QueueableAction>(
    action: A,
    payload: PayloadOf<A> | unknown
  ): Promise<Extract<QueuedOperation, { action: A }> & { durable: boolean }> {
    await ready
    assertStorageReadable()
    if (compatibleClientRequired) throw new QueueError('COMPATIBLE_CLIENT_REQUIRED')
    if (!isQueueableAction(action)) throw new QueueError('NOT_QUEUEABLE')
    const spec = specOf(action)
    if (spec.namespace !== namespace) throw new QueueError('NOT_QUEUEABLE')
    const parsed = spec.parse(payload)
    if (!parsed) throw new QueueError('INVALID_PAYLOAD')
    const id = deps.newKey()
    const target = spec.target(parsed, id)
    const replaceable = ops.filter((o) => o.target === target && o.state !== 'syncing').length
    if (ops.length - replaceable >= QUEUE_MAX_OPS) throw new QueueError('QUEUE_FULL')
    const now = deps.now()
    const op: QueuedOperation = {
      id,
      action,
      v: spec.version,
      target,
      payload: parsed,
      createdAt: now,
      state: 'pending',
      attempts: 0,
      nextAttemptAt: now,
    }
    ops.push(op)
    supersede(target, op)
    const saved = await persist()
    emit({ type: 'change' })
    void drain()
    return { ...op, durable: saved } as Extract<QueuedOperation, { action: A }> & { durable: boolean }
  }

  async function finish(op: QueuedOperation, outcome: Outcome, body: unknown, sendGeneration: number): Promise<'continue' | 'stop'> {
    if (disposed) return 'stop' // abandoned (device purge) while this send was in flight
    if (sendGeneration === diagnosticGeneration) {
      increment('completed')
      if (outcome.kind === 'synced') increment('successes')
      else increment('failures')
      if (outcome.kind === 'conflict') increment('conflicts')
    }
    if (!ops.includes(op)) return outcome.kind === 'auth' ? 'stop' : 'continue' // discarded or cleared meanwhile
    if (outcome.kind === 'synced') {
      ops = ops.filter((o) => o !== op)
      await persist()
      emit({ type: 'synced', op: { ...op, state: 'synced' }, body })
      emit({ type: 'change' })
      return 'continue'
    }
    if (outcome.kind === 'auth') {
      // Terminal: a logged-out or revoked session never replays anything.
      ops = []
      resetDiagnostics()
      await persist()
      emit({ type: 'auth-lost' })
      emit({ type: 'change' })
      return 'stop'
    }
    if (hasNewerForTarget(op)) {
      // A newer intent for the same item is queued; it replaces this one.
      ops = ops.filter((o) => o !== op)
      await persist()
      emit({ type: 'change' })
      return 'continue'
    }
    if (outcome.kind === 'retry') {
      op.attempts += 1
      if (op.attempts >= RETRY_MAX_ATTEMPTS) {
        op.state = 'failed'
        op.lastError = 'MAX_ATTEMPTS'
      } else {
        op.state = 'pending'
        op.lastError = outcome.code
        op.nextAttemptAt = deps.now() + backoffDelay(op.attempts, deps.random())
      }
      await persist()
      emit({ type: 'change' })
      // The network is down: stop instead of failing every other operation too.
      return outcome.code === 'NETWORK' ? 'stop' : 'continue'
    }
    op.attempts += 1
    op.state = outcome.kind
    op.lastError = outcome.code
    await persist()
    emit({ type: 'change' })
    return 'continue'
  }

  function nextDue(now: number): QueuedOperation | undefined {
    const blocked = new Set<string>()
    for (const op of ops) {
      // Keep per-item order: never send a newer intent past an older one still queued.
      if (op.state === 'pending' && op.nextAttemptAt <= now && !blocked.has(op.target)) return op
      if (op.state === 'pending' || op.state === 'syncing') blocked.add(op.target)
    }
    return undefined
  }

  /** Send due operations one at a time. Concurrent callers share one run. */
  function drain(): Promise<void> {
    if (draining) return draining
    draining = (async () => {
      await ready
      try {
        if (storageReadError || purging) return
        while (!disposed && !compatibleClientRequired && deps.isOnline()) {
          const now = deps.now()
          const aged = applyAgeRules(now)
          if (aged.changed) {
            increment('dropped', aged.dropped)
            await persist()
            emit({ type: 'change' })
            if (storageReadError || purging) break
          }
          const op = nextDue(now)
          if (!op) break
          op.state = 'syncing'
          await persist()
          emit({ type: 'change' })
          if (storageReadError || purging || disposed) {
            if (!disposed && !purging && ops.includes(op)) op.state = 'pending'
            emit({ type: 'change' })
            break
          }
          const spec = specOf(op.action)
          let outcome: Outcome
          let body: unknown = null
          const sendGeneration = diagnosticGeneration
          try {
            increment('attempts')
            const res = await deps.send({
              method: spec.method,
              path: typeof spec.path === 'function' ? spec.path(op.payload) : spec.path,
              body: spec.body(op.payload),
              idempotencyKey: op.id,
            })
            body = res.body
            outcome = classifyResponse(res.status, res.body)
          } catch {
            outcome = { kind: 'retry', code: 'NETWORK' }
          }
          if ((await finish(op, outcome, body, sendGeneration)) === 'stop') break
        }
      } finally {
        draining = null
        schedule()
      }
    })()
    return draining
  }

  async function retry(id: string): Promise<void> {
    await ready
    assertStorageReadable()
    const op = ops.find((o) => o.id === id)
    if (!op || (op.state !== 'failed' && op.state !== 'conflict')) return
    if (op.action === 'device.list-item.add' && op.lastError === 'ORIGINAL_DEVICE_REQUIRED') return
    const now = deps.now()
    // The same key is kept so a response lost earlier is still replayed; a key
    // the server rejected as reused needs a fresh one.
    // A create must never renew its age/key: the original send may have committed.
    // Once its 24-hour automatic replay window ends, check the canonical list
    // and discard deliberately rather than risk replay beyond dedupe retention.
    if ((op.action === 'device.list-item.add' || op.action === 'list-item.grocery-add') && (now - op.createdAt > QUEUE_MAX_AGE_MS || op.lastError === 'EXPIRED' || op.lastError === 'IDEMPOTENCY_KEY_REUSED')) {
      op.state = 'failed'
      op.lastError = op.lastError === 'IDEMPOTENCY_KEY_REUSED' ? op.lastError : 'EXPIRED'
      await persist()
      emit({ type: 'change' })
      return
    }
    deps.store.resolveReview?.(op.id)
    if (op.lastError === 'IDEMPOTENCY_KEY_REUSED') op.id = deps.newKey()
    if (op.lastError === 'EXPIRED') op.createdAt = now
    op.state = 'pending'
    op.attempts = 0
    op.nextAttemptAt = now
    op.lastError = undefined
    await persist()
    emit({ type: 'change' })
    void drain()
  }

  async function discard(id: string): Promise<void> {
    await ready
    assertStorageReadable()
    const before = ops.length
    const selected = ops.find(op => op.id === id)
    if (selected && selected.state !== 'syncing') deps.store.resolveReview?.(selected.id)
    ops = ops.filter((o) => o.id !== id || o.state === 'syncing')
    if (ops.length === before) return
    await persist()
    emit({ type: 'change' })
  }

  /** Drop everything (logout, terminal auth). Pending operations are never replayed. */
  async function clear(): Promise<void> {
    if (purgeInProgress) {
      await purgeInProgress
      return
    }
    purging = true
    storageReadError = true
    storageReadGeneration++
    persistenceGeneration++
    ops = []
    resetDiagnostics()
    if (timer !== null) {
      deps.clearTimer(timer)
      timer = null
    }
    const generation = persistenceGeneration
    const run = (async () => {
      const result = await enqueuePersistenceMutation(generation, () => deps.store.remove(), { force: true })
      const cleared = result === 'success'
      if (cleared) {
        compatibleClientRequired = false
        storageReadError = false
        durable = true
      } else if (!compatibleClientRequired) {
        // Keep the queue blocked: a failed purge may have left saved work behind.
        storageReadError = true
        durable = false
      }
      emit({ type: 'change' })
    })()
    purgeInProgress = run
    try {
      await run
    } finally {
      if (purgeInProgress === run) {
        purgeInProgress = null
        purging = false
      }
    }
  }

  /** Reconnect: operations waiting on backoff are tried now (attempt counts are kept). */
  function handleOnline(): Promise<void> {
    const now = deps.now()
    for (const op of ops) if (op.state === 'pending') op.nextAttemptAt = Math.min(op.nextAttemptAt, now)
    return drain()
  }

  return {
    ready,
    diagnostics,
    resetDiagnostics,
    loadReport: () => loadReport,
    /** Stored work remains untouched; reload with a compatible client to recover it. */
    requiresCompatibleClient: () => compatibleClientRequired,
    /** True when the initial or explicit storage read failed; all queue mutations are paused. */
    hasStorageReadError: () => storageReadError,
    storageFailureReason: () => deps.store.failureReason?.() ?? null,
    matchesOwner: (owner: unknown) => deps.store.matchesOwner?.(owner) ?? false,
    usesOwnerRecovery: () => deps.store.usesOwnerRecovery?.() ?? false,
    retryStorageRead,
    legacyRecoveryAvailable: () => deps.store.legacyRecoveryAvailable?.() ?? false,
    previewLegacy,
    migrateLegacy,
    /** False while queued changes exist only in memory because storage refused the last write. */
    isDurable: () => durable && !storageReadError,
    list: snapshot,
    enqueue,
    drain,
    retry,
    discard,
    clear,
    handleOnline,
    subscribe(listener: (event: QueueEvent) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /**
     * Drop everything in memory and stop for good (#274). The browser purge
     * retires the queue first; the ordered compensating remove below ensures
     * an older in-flight write cannot recreate the purged queue.
     */
    abandon() {
      const generation = ++persistenceGeneration
      disposed = true
      resetDiagnostics()
      ops = []
      if (timer !== null) deps.clearTimer(timer)
      timer = null
      listeners.clear()
      // A purge may have deleted storage while an older write was in flight.
      // Queue an ordered remove behind it so the old bytes cannot resurrect.
      void enqueuePersistenceMutation(generation, () => deps.store.remove(), { force: true })
    },
    dispose() {
      disposed = true
      resetDiagnostics()
      if (timer !== null) deps.clearTimer(timer)
      timer = null
      listeners.clear()
    },
  }
}

// ---------------------------------------------------------------------------
// Storage namespaces and adapters.

/** Person queues: one key per signed-in user; the whole namespace is cleared on logout. */
export const PERSON_QUEUE_PREFIX = 'fp-sync:v1:'
export const PERSON_QUEUE_IDB_NAME = 'fp-sync'
export const QUEUE_IDB_STORE = 'kv'

export type QueueNamespace = { kind: 'person'; userId: string } | { kind: 'device' }

/**
 * Where a queue lives. The device namespace is the reserved `fp-device:v1:queue`
 * key in the `fp-device` database, so the shared-device purge (SHARED_DEVICE.md
 * §8) deletes it. It holds the shared tablet's grocery ticks and submitted quick adds (#274/#135).
 */
export function queueLocation(ns: QueueNamespace): { dbName: string; key: string } {
  if (ns.kind === 'device') return { dbName: DEVICE_IDB_NAME, key: DEVICE_QUEUE_KEY }
  if (!ID_PATTERN.test(ns.userId)) throw new Error('Invalid user id for queue namespace')
  return { dbName: PERSON_QUEUE_IDB_NAME, key: `${PERSON_QUEUE_PREFIX}${ns.userId}:queue` }
}

export interface StorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function localStorageQueueStore(storage: StorageLike, key: string): QueueStore {
  return {
    read: async () => storage.getItem(key),
    write: async (value) => storage.setItem(key, value),
    remove: async () => storage.removeItem(key),
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

export function indexedDbQueueStore(idb: IDBFactory, dbName: string, key: string): QueueStore {
  let dbPromise: Promise<IDBDatabase> | null = null
  function open(): Promise<IDBDatabase> {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = idb.open(dbName, 1)
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(QUEUE_IDB_STORE)) req.result.createObjectStore(QUEUE_IDB_STORE)
        }
        req.onsuccess = () => {
          const db = req.result
          // Let logout / device purge delete the database without being blocked.
          db.onversionchange = () => {
            db.close()
            dbPromise = null
          }
          resolve(db)
        }
        req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
        req.onblocked = () => reject(new Error('IndexedDB open blocked'))
      }).catch((error) => {
        dbPromise = null
        throw error
      })
    }
    return dbPromise
  }
  async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open()
    const tx = db.transaction(QUEUE_IDB_STORE, mode)
    const result = request(fn(tx.objectStore(QUEUE_IDB_STORE)))
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
    })
    return result
  }
  return {
    read: async () => {
      const value = await run('readonly', (s) => s.get(key))
      return typeof value === 'string' ? value : null
    },
    write: async (value) => {
      await run('readwrite', (s) => s.put(value, key))
    },
    remove: async () => {
      // A browser device purge deletes the database after retiring its queue.
      // Do not reopen that database just to delete a key that is already gone.
      if (!dbPromise) return
      await run('readwrite', (s) => s.delete(key))
    },
  }
}

export class QueueStorageError extends Error {
  readonly cleanupFailed: boolean
  constructor(options: { cleanupFailed?: boolean } = {}) {
    super('No storage accepted the offline queue')
    this.name = 'QueueStorageError'
    this.cleanupFailed = options.cleanupFailed === true
  }
}

function isStorageCleanupError(error: unknown): error is QueueStorageError {
  return error instanceof QueueStorageError && error.cleanupFailed
}

const preferredPersistenceLanes = new Map<string, object>()

/**
 * IndexedDB when it works, localStorage otherwise. Every candidate is probed
 * before choosing an authority. Identical copies, or one known nonempty copy,
 * can recover; divergent nonempty copies and an unreadable empty fallback fail
 * closed so stale work is never selected arbitrarily. A successful write keeps
 * one authoritative copy and must clear other copies before reporting success;
 * `remove` always attempts every candidate and blocks the adapter if cleanup
 * fails. There is deliberately no silent in-memory store here: the queue
 * itself holds operations in memory.
 */
export function preferredQueueStore(
  location: { dbName: string; key: string },
  env: { indexedDB?: IDBFactory | null; localStorage?: StorageLike | null }
): QueueStore {
  const { candidates, persistenceLane } = queueStoreCandidates(location, env)
  return fallbackQueueStore(candidates, persistenceLane)
}

/** Shared physical stores/lane for legacy and ownership-aware adapters. */
export function queueStoreCandidates(
  location: { dbName: string; key: string },
  env: { indexedDB?: IDBFactory | null; localStorage?: StorageLike | null }
): { candidates: QueueStore[]; persistenceLane: object } {
  const candidates: QueueStore[] = []
  if (env.indexedDB) candidates.push(indexedDbQueueStore(env.indexedDB, location.dbName, location.key))
  if (env.localStorage) candidates.push(localStorageQueueStore(env.localStorage, location.key))
  const laneKey = `${location.dbName}\u0000${location.key}`
  let persistenceLane = preferredPersistenceLanes.get(laneKey)
  if (!persistenceLane) {
    persistenceLane = {}
    preferredPersistenceLanes.set(laneKey, persistenceLane)
  }
  return { candidates, persistenceLane }
}

/** The fallback chain behind `preferredQueueStore`, in preference order. */
export function fallbackQueueStore(candidates: QueueStore[], persistenceLane?: object): QueueStore {
  let current = -1
  let authorityBlocked = false
  let choosing: Promise<string | null> | null = null

  function choose(): Promise<string | null> {
    if (authorityBlocked) return Promise.reject(new QueueStorageError())
    if (!choosing) {
      choosing = (async () => {
        const order = current >= 0 ? [current, ...candidates.map((_, i) => i).filter((i) => i !== current)] : candidates.map((_, i) => i)
        const readable: Array<{ index: number; value: string | null }> = []
        let readFailures = 0
        for (const i of order) {
          try {
            readable.push({ index: i, value: await candidates[i].read() })
          } catch {
            // Blocked or unavailable (private mode, old WebView): keep probing every candidate.
            readFailures++
          }
        }
        const nonempty = readable.filter(({ value }) => value !== null) as Array<{ index: number; value: string }>
        const snapshots = new Set(nonempty.map(({ value }) => value))
        if (snapshots.size > 1) {
          // Do not choose a primary or fallback when both contain different work.
          current = -1
          throw new QueueStorageError()
        }
        if (nonempty.length === 0) {
          if (readFailures > 0 || readable.length === 0) {
            current = -1
            throw new QueueStorageError()
          }
          current = readable[0].index
          return null
        }
        current = nonempty[0].index
        return nonempty[0].value
      })().finally(() => {
        choosing = null
      })
    }
    return choosing
  }

  async function writeThrough(op: (store: QueueStore) => Promise<void>): Promise<void> {
    await choose()
    if (current < 0) throw new QueueStorageError()
    // Keep the current authority first, then probe every other store in
    // preference order. A fallback can become unwritable after it was chosen;
    // do not leave a writable primary unused in that case.
    const order = [current, ...candidates.map((_, i) => i).filter((i) => i !== current)]
    for (const i of order) {
      try {
        await op(candidates[i])
        current = i
        // Keep one authoritative copy after a successful write. Any stale or
        // duplicate fallback must be removed before reporting durability. A
        // failed cleanup leaves an unknown second authority, so pause instead
        // of claiming the write is safely durable.
        let cleanupFailed = false
        for (let j = 0; j < candidates.length; j++) {
          if (j !== i) {
            try {
              await candidates[j].remove()
            } catch {
              cleanupFailed = true
            }
          }
        }
        if (cleanupFailed) {
          current = -1
          authorityBlocked = true
          throw new QueueStorageError({ cleanupFailed: true })
        }
        return
      } catch {
        if (authorityBlocked) throw new QueueStorageError({ cleanupFailed: true })
        // This store refused the write: fall through to the next one.
      }
    }
    throw new QueueStorageError()
  }

  async function removeAll(): Promise<void> {
    if (choosing) await choosing.catch(() => {})
    let failed = false
    let removed = false
    for (const candidate of candidates) {
      try {
        await candidate.remove()
        removed = true
      } catch {
        failed = true
      }
    }
    current = -1
    if (failed || !removed) {
      authorityBlocked = true
      throw new QueueStorageError()
    }
    authorityBlocked = false
  }

  return {
    read: () => choose(),
    write: (v) => writeThrough((store) => store.write(v)),
    remove: removeAll,
    persistenceLane,
  }
}

/**
 * Remove every person queue on this browser (logout). Drops the whole
 * `fp-sync:v1:` localStorage namespace and the `fp-sync` database.
 */
export async function clearPersonQueues(env: {
  storages: StorageLike[]
  deleteIndexedDb: (name: string) => Promise<void>
}): Promise<void> {
  for (const storage of env.storages) {
    try {
      const doomed: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key && key.startsWith(PERSON_QUEUE_PREFIX)) doomed.push(key)
      }
      for (const key of doomed) storage.removeItem(key)
    } catch {
      // Blocked storage: nothing to clear.
    }
  }
  try {
    await env.deleteIndexedDb(PERSON_QUEUE_IDB_NAME)
  } catch {
    // Nothing to delete.
  }
}
