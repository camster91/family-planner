/**
 * Offline mutation queue (#162; OFFLINE_SYNC.md). Pure unit tests with an
 * injected store, network, clock, randomness and timers. Restart persistence
 * runs against fake-indexeddb and the localStorage fallback.
 */
import { IDBFactory } from 'fake-indexeddb'
import {
  backoffDelay,
  classifyResponse,
  clearPersonQueues,
  createOfflineQueue,
  isCheckedOperation,
  fallbackQueueStore,
  indexedDbQueueStore,
  isQueueableAction,
  localStorageQueueStore,
  parseStoredQueue,
  preferredQueueStore,
  QUEUE_MAX_AGE_MS,
  QUEUE_MAX_OPS,
  QUEUE_RETENTION_MS,
  QUEUE_SCHEMA_VERSION,
  QUEUEABLE_ACTIONS,
  QueueError,
  QueueStorageError,
  queueLocation,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_ATTEMPTS,
  RETRY_MAX_DELAY_MS,
  serializeQueue,
  type OfflineQueueDeps,
  type QueueEvent,
  type QueueStore,
  type SendRequest,
} from '../offline-queue'
import { createDeviceClient, DEVICE_IDB_NAME, DEVICE_QUEUE_KEY } from '../device-client'

class MemoryStorage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null
  }
  getItem(k: string) {
    return this.map.has(k) ? (this.map.get(k) as string) : null
  }
  setItem(k: string, v: string) {
    this.map.set(k, v)
  }
  removeItem(k: string) {
    this.map.delete(k)
  }
  keys() {
    return Array.from(this.map.keys())
  }
}

function memoryStore(initial: string | null = null): QueueStore & { value: string | null } {
  const s = {
    value: initial,
    read: async () => s.value,
    write: async (v: string) => {
      s.value = v
    },
    remove: async () => {
      s.value = null
    },
  }
  return s
}

type Reply = { status: number; body?: unknown } | 'network'

function setup(
  opts: {
    store?: QueueStore
    replies?: Reply[]
    online?: boolean
    now?: number
    random?: number
    namespace?: 'person' | 'device'
  } = {}
) {
  let now = opts.now ?? 1_000_000
  let online = opts.online ?? true
  let keySeq = 0
  const replies = [...(opts.replies ?? [])]
  const sent: SendRequest[] = []
  const timers: Array<{ fn: () => void; at: number; id: number }> = []
  let timerSeq = 0
  const store = opts.store ?? memoryStore()
  const deps: OfflineQueueDeps = {
    namespace: opts.namespace,
    store,
    send: async (r) => {
      sent.push(r)
      const reply = replies.shift() ?? { status: 200, body: { success: true } }
      if (reply === 'network') throw new TypeError('Failed to fetch')
      return { status: reply.status, body: reply.body ?? null }
    },
    now: () => now,
    random: () => opts.random ?? 0.5,
    newKey: () => `key-${String(++keySeq).padStart(4, '0')}-abcdefghijkl`,
    isOnline: () => online,
    setTimer: (fn, ms) => {
      const id = ++timerSeq
      timers.push({ fn, at: now + ms, id })
      return id
    },
    clearTimer: (id) => {
      const idx = timers.findIndex((t) => t.id === id)
      if (idx >= 0) timers.splice(idx, 1)
    },
  }
  const queue = createOfflineQueue(deps)
  const events: QueueEvent[] = []
  queue.subscribe((e) => events.push(e))
  return {
    queue,
    store,
    sent,
    events,
    replies,
    timers,
    setOnline: (v: boolean) => (online = v),
    advance: async (ms: number) => {
      now += ms
      for (const t of [...timers].filter((t) => t.at <= now)) {
        timers.splice(timers.indexOf(t), 1)
        t.fn()
      }
      await flush()
    },
    get now() {
      return now
    },
  }
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await new Promise((r) => setImmediate(r))
}

const tick = (itemId: string, checked = true) => ({ itemId, checked })

describe('allowlist', () => {
  it('queues only allowlisted actions, never arbitrary requests', async () => {
    const { queue } = setup({ online: false })
    for (const action of ['list.delete', 'list-item.delete', 'budget.transaction', 'chore.verify', 'auth.password', 'fetch', '__proto__', 'toString']) {
      expect(isQueueableAction(action)).toBe(false)
      await expect(queue.enqueue(action as any, {})).rejects.toMatchObject({ code: 'NOT_QUEUEABLE' })
    }
    expect(queue.list()).toHaveLength(0)
  })

  it('allowlisted routes are non-destructive, non-finance, non-auth', () => {
    for (const [name, spec] of Object.entries(QUEUEABLE_ACTIONS)) {
      expect(spec.method).not.toBe('DELETE')
      const path =
        typeof spec.path === 'function' ? spec.path({ itemId: 'x', checked: true, actingMemberId: 'm', listId: 'l', content: 'Milk' }) : spec.path
      // The shared tablet's own variant (#274) lives under /api/device/ by design (SHARED_DEVICE.md §12.3).
      const words =
        spec.namespace === 'device'
          ? `${name.replace(/^device\./, '')} ${path.replace(/^\/api\/device\//, '/api/')}`
          : `${name} ${path}`
      expect(words).not.toMatch(/delete|budget|transaction|allowance|verify|approve|auth|password|pin|elevation|device|invite|export|medic/i)
    }
    expect(QUEUEABLE_ACTIONS['device.list-item.set-checked'].path({ itemId: 'item-1', checked: true })).toBe(
      '/api/device/lists/items/item-1'
    )
  })

  it('keeps the minimum payload (ids and desired state only) and validates it', async () => {
    const { queue, store } = setup({ online: false })
    await queue.enqueue('list-item.set-checked', { itemId: 'item-1', checked: true, content: 'Secret milk', name: 'Avery' })
    expect((store as any).value).not.toMatch(/Secret|Avery/)
    expect(queue.list()[0].payload).toEqual({ itemId: 'item-1', checked: true })
    for (const bad of [{ itemId: 'x' }, { itemId: '', checked: true }, { itemId: 'a b', checked: true }, { itemId: 'x', checked: 'yes' }, null]) {
      await expect(queue.enqueue('list-item.set-checked', bad)).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    }
  })
})

describe('state transitions', () => {
  it('pending -> syncing -> synced (removed), with the key sent as Idempotency-Key', async () => {
    const t = setup({ online: false })
    const op = await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(t.queue.list()[0].state).toBe('pending')
    t.setOnline(true)
    const states: string[] = []
    t.queue.subscribe(() => states.push(t.queue.list()[0]?.state ?? 'gone'))
    await t.queue.handleOnline()
    expect(states).toContain('syncing')
    expect(t.sent).toEqual([
      { method: 'PATCH', path: '/api/lists/items/update', body: { itemId: 'item-1', checked: true }, idempotencyKey: op.id },
    ])
    expect(t.queue.list()).toHaveLength(0)
    expect(t.events.some((e) => e.type === 'synced' && e.op.id === op.id && e.op.state === 'synced')).toBe(true)
    expect((t.store as any).value).toBeNull()
  })

  it('network failure keeps it pending with backoff and retries with the same key', async () => {
    const t = setup({ replies: ['network', { status: 200 }] })
    const op = await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await flush()
    expect(t.queue.list()[0]).toMatchObject({ state: 'pending', attempts: 1, lastError: 'NETWORK' })
    expect(t.timers).toHaveLength(1)
    await t.advance(RETRY_MAX_DELAY_MS)
    expect(t.sent.map((s) => s.idempotencyKey)).toEqual([op.id, op.id])
    expect(t.queue.list()).toHaveLength(0)
  })

  it('5xx and 409 IN_PROGRESS are retried; after RETRY_MAX_ATTEMPTS it is failed and stays visible', async () => {
    const replies: Reply[] = [{ status: 409, body: { error: { code: 'IDEMPOTENCY_IN_PROGRESS' } } }]
    for (let i = 1; i < RETRY_MAX_ATTEMPTS; i++) replies.push({ status: 503 })
    const t = setup({ replies })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    for (let i = 0; i < RETRY_MAX_ATTEMPTS + 2; i++) await t.advance(RETRY_MAX_DELAY_MS)
    expect(t.sent).toHaveLength(RETRY_MAX_ATTEMPTS)
    expect(t.queue.list()[0]).toMatchObject({ state: 'failed', lastError: 'MAX_ATTEMPTS' })
    expect(t.timers).toHaveLength(0)
  })

  it('404 is a conflict, 403 and 422 are failed; retry and discard work', async () => {
    const t = setup({
      replies: [
        { status: 404, body: { error: 'Item not found' } },
        { status: 403, body: { error: 'Forbidden' } },
        { status: 200 },
      ],
    })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await t.queue.enqueue('list-item.set-checked', tick('item-2'))
    await flush()
    const [a, b] = t.queue.list()
    expect(a).toMatchObject({ state: 'conflict', lastError: 'NOT_FOUND' })
    expect(b).toMatchObject({ state: 'failed', lastError: 'FORBIDDEN' })
    await t.queue.discard(a.id)
    await t.queue.retry(b.id)
    await flush()
    expect(t.sent.at(-1)!.idempotencyKey).toBe(b.id)
    expect(t.queue.list()).toHaveLength(0)
  })

  it('a key the server calls reused gets a fresh key on retry', async () => {
    const t = setup({ replies: [{ status: 422, body: { error: { code: 'IDEMPOTENCY_KEY_REUSED' } } }, { status: 200 }] })
    const op = await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await flush()
    expect(t.queue.list()[0]).toMatchObject({ state: 'failed', lastError: 'IDEMPOTENCY_KEY_REUSED' })
    await t.queue.retry(op.id)
    await flush()
    expect(t.sent[1].idempotencyKey).not.toBe(op.id)
  })

  it('401 drops the whole queue and never replays', async () => {
    const t = setup({ replies: [{ status: 401, body: { error: { code: 'DEVICE_REVOKED' } } }] })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    t.setOnline(false)
    await t.queue.enqueue('list-item.set-checked', tick('item-2'))
    t.setOnline(true)
    await t.queue.drain()
    await flush()
    expect(t.queue.list()).toHaveLength(0)
    expect(t.sent).toHaveLength(1)
    expect(t.events.some((e) => e.type === 'auth-lost')).toBe(true)
    expect((t.store as any).value).toBeNull()
  })

  it('newest intent per item wins; per-item order is kept while one is in flight', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.set-checked', tick('item-1', true))
    await t.queue.enqueue('list-item.set-checked', tick('item-1', false))
    expect(t.queue.list()).toHaveLength(1)
    expect(t.queue.list().filter(isCheckedOperation)[0].payload.checked).toBe(false)

    // In flight: the new intent is queued behind it, not dropped.
    let release!: (v: { status: number; body: unknown }) => void
    const slow = new Promise<{ status: number; body: unknown }>((r) => (release = r))
    const sent: SendRequest[] = []
    const q = createOfflineQueue({
      store: memoryStore(),
      send: async (r) => {
        sent.push(r)
        return sent.length === 1 ? slow : { status: 200, body: null }
      },
      now: () => 0,
      random: () => 0.5,
      newKey: (() => {
        let n = 0
        return () => `k-${++n}-aaaaaaaaaaaaaaaaaa`
      })(),
      isOnline: () => true,
      setTimer: () => 0,
      clearTimer: () => {},
    })
    await q.enqueue('list-item.set-checked', tick('item-1', true))
    await flush()
    await q.enqueue('list-item.set-checked', tick('item-1', false))
    expect(q.list().map((o) => o.state)).toEqual(['syncing', 'pending'])
    release({ status: 200, body: null })
    await flush()
    await q.drain()
    expect(sent.map((s) => s.body.checked)).toEqual([true, false])
    expect(q.list()).toHaveLength(0)
  })

  it('single flight: concurrent drains share one run and send each op once', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await t.queue.enqueue('list-item.set-checked', tick('item-2'))
    t.setOnline(true)
    const a = t.queue.drain()
    const b = t.queue.drain()
    const c = t.queue.handleOnline()
    expect(a).toBe(b)
    await Promise.all([a, b, c])
    expect(t.sent.map((s) => s.body.itemId)).toEqual(['item-1', 'item-2'])
  })

  it('does not send while offline', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await t.queue.drain()
    await t.advance(RETRY_MAX_DELAY_MS * 10)
    expect(t.sent).toHaveLength(0)
    expect(t.queue.list()[0].state).toBe('pending')
  })
})

describe('bounds and cleanup', () => {
  it(`refuses the ${QUEUE_MAX_OPS + 1}th operation instead of evicting one`, async () => {
    const t = setup({ online: false })
    for (let i = 0; i < QUEUE_MAX_OPS; i++) await t.queue.enqueue('list-item.set-checked', tick(`item-${i}`))
    await expect(t.queue.enqueue('list-item.set-checked', tick('item-new'))).rejects.toBeInstanceOf(QueueError)
    await expect(t.queue.enqueue('list-item.set-checked', tick('item-new'))).rejects.toMatchObject({ code: 'QUEUE_FULL' })
    // Replacing an existing item's intent is still allowed at the limit.
    await t.queue.enqueue('list-item.set-checked', tick('item-0', false))
    expect(t.queue.list()).toHaveLength(QUEUE_MAX_OPS)
  })

  it('a pending operation older than the max age becomes failed (EXPIRED) and is not sent', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await t.advance(QUEUE_MAX_AGE_MS + 1)
    t.setOnline(true)
    await t.queue.drain()
    expect(t.sent).toHaveLength(0)
    expect(t.queue.list()[0]).toMatchObject({ state: 'failed', lastError: 'EXPIRED' })
    // Retry is an explicit, fresh intent.
    await t.queue.retry(t.queue.list()[0].id)
    await flush()
    expect(t.sent).toHaveLength(1)
  })

  it('drops failed/conflict operations past the retention on load and reports them', async () => {
    const now = 50 * QUEUE_RETENTION_MS
    const old = { id: 'old-key-aaaaaaaaaaaaaa', action: 'list-item.set-checked', v: 1, payload: tick('a'), createdAt: now - QUEUE_RETENTION_MS - 1, state: 'failed', attempts: 8, nextAttemptAt: 0 }
    const fresh = { ...old, id: 'fresh-key-aaaaaaaaaaaa', createdAt: now - 1000, state: 'conflict' }
    const t = setup({ online: false, now, store: memoryStore(JSON.stringify({ v: 1, ops: [old, fresh] })) })
    await t.queue.ready
    expect(t.queue.list().map((o) => o.id)).toEqual(['fresh-key-aaaaaaaaaaaa'])
    expect(t.queue.loadReport().dropped).toBe(1)
    expect(t.events.some((e) => e.type === 'dropped')).toBe(true)
  })

  it('clear() empties memory and storage', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    await t.queue.clear()
    expect(t.queue.list()).toHaveLength(0)
    expect((t.store as any).value).toBeNull()
  })

  it('serializes a delayed write before clear removes the queue', async () => {
    let releaseWrite!: () => void
    let writeStarted!: () => void
    const writeReady = new Promise<void>((resolve) => { writeStarted = resolve })
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
    let value: string | null = null
    const remove = jest.fn(async () => { value = null })
    const store: QueueStore = {
      read: async () => value,
      write: jest.fn(async (next) => {
        writeStarted()
        await writeGate
        value = next
      }),
      remove,
    }
    const queue = createOfflineQueue({
      store,
      send: async () => ({ status: 200, body: null }),
      now: () => 1000,
      random: () => 0.5,
      newKey: () => 'delayed-key-abcdefghijkl',
      isOnline: () => false,
      setTimer: () => null,
      clearTimer: () => {},
    })
    const enqueue = queue.enqueue('list-item.set-checked', tick('item-1'))
    await writeReady
    const clear = queue.clear()
    expect(remove).not.toHaveBeenCalled()
    releaseWrite()
    await Promise.all([enqueue, clear])
    expect(remove).toHaveBeenCalledTimes(1)
    expect(value).toBeNull()
    expect(queue.list()).toEqual([])
  })

  it('fences clear before the initial storage read resolves', async () => {
    let releaseRead!: (value: string | null) => void
    const read = new Promise<string | null>((resolve) => { releaseRead = resolve })
    const remove = jest.fn(async () => {})
    const queue = createOfflineQueue({
      store: { read: () => read, write: async () => {}, remove },
      send: async () => ({ status: 200, body: null }),
      now: () => 1000,
      random: () => 0.5,
      newKey: () => 'clear-before-read-abcdefghijkl',
      isOnline: () => false,
      setTimer: () => null,
      clearTimer: () => {},
    })
    const clear = queue.clear()
    await flush()
    expect(remove).toHaveBeenCalledTimes(1)
    releaseRead(JSON.stringify({ v: 1, ops: [{ id: 'saved-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: tick('saved'), createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] }))
    await Promise.all([queue.ready, clear])
    expect(queue.list()).toEqual([])
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe('versioning and corruption', () => {
  const op = { id: 'aaaaaaaaaaaaaaaaaaaa', action: 'list-item.set-checked', v: 1, payload: tick('i'), createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }

  it('round-trips the current schema version', () => {
    const parsed = parseStoredQueue(JSON.stringify({ v: QUEUE_SCHEMA_VERSION, ops: [op] }))
    expect(parsed.dropped).toBe(0)
    expect(JSON.parse(serializeQueue(parsed.ops))).toMatchObject({ v: QUEUE_SCHEMA_VERSION, ops: [{ id: op.id, target: 'list-item:i' }] })
  })

  it.each([
    { v: 2, ops: [op] },
    { v: 1, ops: [op, { ...op, id: 'bbbbbbbbbbbbbbbbbbbb', v: 2 }] },
    { v: 1, ops: [op, { ...op, id: 'bbbbbbbbbbbbbbbbbbbb', action: 'future-action' }] },
  ])('retains unfamiliar stored work byte-for-byte without sending or overwriting it: %j', async container => {
    const raw = JSON.stringify(container, null, 2)
    const store = memoryStore(raw)
    const write = jest.spyOn(store, 'write')
    const remove = jest.spyOn(store, 'remove')
    const t = setup({ store })
    await t.queue.ready
    expect(t.queue.requiresCompatibleClient()).toBe(true)
    expect(t.queue.list()).toEqual([])
    expect(t.queue.loadReport()).toEqual({ dropped: 0 })
    await t.queue.drain()
    await t.queue.handleOnline()
    await t.queue.retry(op.id)
    await t.queue.discard(op.id)
    await expect(t.queue.enqueue('list-item.set-checked', tick('new'))).rejects.toMatchObject({ code: 'COMPATIBLE_CLIENT_REQUIRED' })
    expect(t.sent).toEqual([])
    expect(t.timers).toEqual([])
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(store.value).toBe(raw)
    t.queue.dispose()
    const restarted = setup({ store })
    await restarted.queue.ready
    await restarted.queue.drain()
    expect(restarted.queue.requiresCompatibleClient()).toBe(true)
    expect(restarted.sent).toEqual([])
    expect(store.value).toBe(raw)
    // Privacy purge is still explicit and terminal, including unfamiliar work.
    await restarted.queue.clear()
    expect(store.value).toBeNull()
    expect(restarted.queue.requiresCompatibleClient()).toBe(false)
  })

  it('does not let a foreign queue action turn into replay or a compatibility grant', async () => {
    const foreign = { ...op, action: 'device.list-item.set-checked', v: 2 }
    const t = setup({ online: false, store: memoryStore(JSON.stringify({ v: 1, ops: [foreign, op] })) })
    await t.queue.ready
    expect(t.queue.requiresCompatibleClient()).toBe(false)
    expect(t.queue.loadReport().dropped).toBe(1)
    expect(t.queue.list().map(o => o.id)).toEqual([op.id])
    expect(t.sent).toEqual([])
  })

  it('does not overwrite retained work if an explicit purge cannot remove storage', async () => {
    const store = memoryStore(JSON.stringify({ v: 2, ops: [op] }))
    jest.spyOn(store, 'remove').mockRejectedValue(new Error('blocked storage'))
    const original = store.value
    const t = setup({ store })
    await t.queue.ready
    await t.queue.clear()
    expect(t.queue.requiresCompatibleClient()).toBe(true)
    await expect(t.queue.enqueue('list-item.set-checked', tick('new'))).rejects.toMatchObject({ code: 'COMPATIBLE_CLIENT_REQUIRED' })
    expect(store.value).toBe(original)
    expect(t.sent).toEqual([])
  })

  it('quarantines a future container even when its envelope no longer has the v1 ops field', async () => {
    const raw = JSON.stringify({ v: 2, operations: [{ id: op.id, action: 'future-action', v: 2, payload: { memberId: 'future-member' } }] }, null, 2)
    const store = memoryStore(raw)
    const write = jest.spyOn(store, 'write')
    const remove = jest.spyOn(store, 'remove')
    const t = setup({ store })

    await t.queue.ready

    expect(t.queue.requiresCompatibleClient()).toBe(true)
    expect(t.queue.list()).toEqual([])
    expect(t.queue.loadReport()).toEqual({ dropped: 0 })
    await t.queue.drain()
    expect(t.sent).toEqual([])
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(store.value).toBe(raw)
  })

  it('drops unknown container versions, unknown operation versions, unknown actions and corrupt data', () => {
    expect(parseStoredQueue(JSON.stringify({ v: 99, ops: [op, op] }))).toEqual({ ops: [], dropped: 2 })
    expect(parseStoredQueue('{not json').dropped).toBe(1)
    expect(parseStoredQueue(JSON.stringify([op])).dropped).toBe(1)
    const mixed = parseStoredQueue(
      JSON.stringify({
        v: 1,
        ops: [
          op,
          { ...op, id: 'bbbbbbbbbbbbbbbbbbbb', v: 2 },
          { ...op, id: 'cccccccccccccccccccc', action: 'list-item.delete' },
          { ...op, id: 'dddddddddddddddddddd', payload: { itemId: 'i' } },
          { ...op, id: 'short' },
          { ...op }, // duplicate id
          { ...op, id: 'eeeeeeeeeeeeeeeeeeee', state: 'weird' },
        ],
      })
    )
    expect(mixed.ops.map((o) => o.id)).toEqual([op.id])
    expect(mixed.dropped).toBe(6)
  })

  it('an operation that was syncing when the app died is pending again (same key)', () => {
    const parsed = parseStoredQueue(JSON.stringify({ v: 1, ops: [{ ...op, state: 'syncing' }] }))
    expect(parsed.ops[0]).toMatchObject({ state: 'pending', id: op.id })
  })

  it('never keeps more than the maximum from storage', () => {
    const ops = Array.from({ length: QUEUE_MAX_OPS + 5 }, (_, i) => ({ ...op, id: `${'k'.repeat(16)}${i}`, payload: tick(`i${i}`) }))
    const parsed = parseStoredQueue(JSON.stringify({ v: 1, ops }))
    expect(parsed.ops).toHaveLength(QUEUE_MAX_OPS)
    expect(parsed.dropped).toBe(5)
  })
})

describe('backoff', () => {
  it('grows exponentially with jitter and is capped', () => {
    expect(backoffDelay(1, 0)).toBe(RETRY_BASE_DELAY_MS / 2)
    expect(backoffDelay(1, 1)).toBe(RETRY_BASE_DELAY_MS)
    expect(backoffDelay(3, 1)).toBe(RETRY_BASE_DELAY_MS * 4)
    for (let n = 1; n < 40; n++) {
      for (const r of [0, 0.3, 1, 7]) {
        const d = backoffDelay(n, r)
        expect(d).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS)
        expect(d).toBeGreaterThanOrEqual(RETRY_BASE_DELAY_MS / 2)
      }
    }
    expect(backoffDelay(30, 1)).toBe(RETRY_MAX_DELAY_MS)
  })

  it('classifies responses', () => {
    expect(classifyResponse(200, null).kind).toBe('synced')
    expect(classifyResponse(401, null).kind).toBe('auth')
    expect(classifyResponse(409, { error: { code: 'IDEMPOTENCY_IN_PROGRESS' } }).kind).toBe('retry')
    expect(classifyResponse(429, null).kind).toBe('retry')
    expect(classifyResponse(500, null).kind).toBe('retry')
    expect(classifyResponse(404, null).kind).toBe('conflict')
    expect(classifyResponse(409, null).kind).toBe('conflict')
    expect(classifyResponse(400, null).kind).toBe('failed')
  })
})

describe('persistence across restart', () => {
  it('IndexedDB: a queued operation survives a new queue instance and syncs once with its key', async () => {
    const idb = new IDBFactory()
    const loc = queueLocation({ kind: 'person', userId: 'user-1' })
    const first = setup({ online: false, store: indexedDbQueueStore(idb, loc.dbName, loc.key) })
    const op = await first.queue.enqueue('list-item.set-checked', tick('item-1'))
    first.queue.dispose()

    const second = setup({ online: true, store: indexedDbQueueStore(idb, loc.dbName, loc.key) })
    await second.queue.ready
    expect(second.queue.list().map((o) => o.id)).toEqual([op.id])
    await second.queue.drain()
    expect(second.sent.map((s) => s.idempotencyKey)).toEqual([op.id])
    const third = setup({ online: true, store: indexedDbQueueStore(idb, loc.dbName, loc.key) })
    await third.queue.ready
    expect(third.queue.list()).toHaveLength(0)
  })

  it('falls back to localStorage when IndexedDB is unavailable', async () => {
    const storage = new MemoryStorage()
    const loc = queueLocation({ kind: 'person', userId: 'user-1' })
    storage.setItem(loc.key, JSON.stringify({ v: QUEUE_SCHEMA_VERSION, ops: [] }))
    const broken = { open: () => { throw new Error('blocked') } } as unknown as IDBFactory
    const first = setup({ online: false, store: preferredQueueStore(loc, { indexedDB: broken, localStorage: storage }) })
    const op = await first.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(storage.keys()).toEqual(['fp-sync:v1:user-1:queue'])
    const second = setup({ online: false, store: localStorageQueueStore(storage, loc.key) })
    await second.queue.ready
    expect(second.queue.list()[0].id).toBe(op.id)
  })

  it('prefers IndexedDB when it works', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const loc = queueLocation({ kind: 'person', userId: 'user-1' })
    const t = setup({ online: false, store: preferredQueueStore(loc, { indexedDB: idb, localStorage: storage }) })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(storage.keys()).toEqual([])
    expect(await indexedDbQueueStore(idb, loc.dbName, loc.key).read()).toContain('item-1')
  })
})

describe('namespaces, logout and device purge', () => {
  it('scopes person queues by user id', () => {
    expect(queueLocation({ kind: 'person', userId: 'u1' }).key).toBe('fp-sync:v1:u1:queue')
    expect(queueLocation({ kind: 'person', userId: 'u2' }).key).not.toBe(queueLocation({ kind: 'person', userId: 'u1' }).key)
    expect(() => queueLocation({ kind: 'person', userId: '../x' })).toThrow()
  })

  it('logout clears every person queue on the browser (localStorage and IndexedDB)', async () => {
    const storage = new MemoryStorage()
    storage.setItem('fp-sync:v1:u1:queue', '{}')
    storage.setItem('fp-sync:v1:u2:queue', '{}')
    storage.setItem('familyPlanner_theme', 'dark')
    const idb = new IDBFactory()
    const loc = queueLocation({ kind: 'person', userId: 'u1' })
    await indexedDbQueueStore(idb, loc.dbName, loc.key).write('x')
    await clearPersonQueues({
      storages: [storage],
      deleteIndexedDb: (name) =>
        new Promise<void>((resolve) => {
          const req = idb.deleteDatabase(name)
          req.onsuccess = () => resolve()
          req.onerror = () => resolve()
        }),
    })
    expect(storage.keys()).toEqual(['familyPlanner_theme'])
    expect(await indexedDbQueueStore(idb, loc.dbName, loc.key).read()).toBeNull()
  })

  it('the device queue uses the reserved fp-device key and database, which the §8 purge deletes', async () => {
    expect(queueLocation({ kind: 'device' })).toEqual({ dbName: DEVICE_IDB_NAME, key: DEVICE_QUEUE_KEY })
    const storage = new MemoryStorage()
    const t = setup({ online: false, store: localStorageQueueStore(storage, DEVICE_QUEUE_KEY) })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(storage.keys()).toEqual([DEVICE_QUEUE_KEY])
    const deleted: string[] = []
    const client = createDeviceClient({
      fetch: async () => new Response(null, { status: 404 }),
      csrfToken: () => null,
      now: () => 0,
      isVisible: () => true,
      storages: () => [storage],
      deleteIndexedDb: async (name: string) => {
        deleted.push(name)
      },
      clearCaches: async () => {},
      navigate: () => {},
    })
    await client.purge()
    expect(storage.keys()).toEqual([])
    expect(deleted).toContain(DEVICE_IDB_NAME)
  })
})

describe('offline: no retry timers (Codex P1 on #247)', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  function realTimerQueue(online: { value: boolean }, send: OfflineQueueDeps['send']) {
    let n = 0
    return createOfflineQueue({
      store: memoryStore(),
      send,
      now: () => Date.now(),
      random: () => 0.5,
      newKey: () => `offline-key-${++n}-aaaaaaaaaa`,
      isOnline: () => online.value,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    })
  }

  it('a due operation while offline schedules no timer, and draining resumes on online', async () => {
    jest.useFakeTimers()
    const online = { value: false }
    const sent: SendRequest[] = []
    const queue = realTimerQueue(online, async (r) => {
      sent.push(r)
      return { status: 200, body: null }
    })
    await queue.enqueue('list-item.set-checked', tick('item-1'))
    for (let i = 0; i < 5; i++) await queue.drain()
    expect(jest.getTimerCount()).toBe(0)
    // Time passing during the outage does nothing at all.
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(jest.getTimerCount()).toBe(0)
    expect(sent).toHaveLength(0)
    expect(queue.list()[0]).toMatchObject({ state: 'pending', attempts: 0 })

    online.value = true
    await queue.handleOnline()
    expect(sent).toHaveLength(1)
    expect(queue.list()).toHaveLength(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('a backoff timer that fires after the connection dropped does not re-arm itself', async () => {
    jest.useFakeTimers()
    const online = { value: true }
    let fail = true
    const sent: SendRequest[] = []
    const queue = realTimerQueue(online, async (r) => {
      sent.push(r)
      if (fail) throw new TypeError('Failed to fetch')
      return { status: 200, body: null }
    })
    await queue.enqueue('list-item.set-checked', tick('item-1'))
    await jest.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(1)
    expect(jest.getTimerCount()).toBe(1) // backoff while online

    online.value = false
    await jest.advanceTimersByTimeAsync(RETRY_MAX_DELAY_MS)
    expect(jest.getTimerCount()).toBe(0)
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(sent).toHaveLength(1)

    fail = false
    online.value = true
    await queue.handleOnline()
    expect(sent).toHaveLength(2)
    expect(queue.list()).toHaveLength(0)
  })
})

describe('durability (Codex P2 on #247)', () => {
  function flakyStore(): QueueStore & { failing: boolean; value: string | null } {
    const s = {
      failing: false,
      value: null as string | null,
      read: async () => s.value,
      write: async (v: string) => {
        if (s.failing) throw new DOMException('quota', 'QuotaExceededError')
        s.value = v
      },
      remove: async () => {
        if (s.failing) throw new DOMException('quota', 'QuotaExceededError')
        s.value = null
      },
    }
    return s
  }

  it('reports a failed write: enqueue says not durable, the queue says so, and it recovers', async () => {
    const store = flakyStore()
    const t = setup({ online: false, store })
    const first = await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(first.durable).toBe(true)
    expect(t.queue.isDurable()).toBe(true)

    store.failing = true
    const changes = t.events.length
    const second = await t.queue.enqueue('list-item.set-checked', tick('item-2'))
    expect(second.durable).toBe(false)
    expect(t.queue.isDurable()).toBe(false)
    expect(t.events.length).toBeGreaterThan(changes)
    // Still queued in memory and still sent once the network is back.
    expect(t.queue.list().filter(isCheckedOperation).map((o) => o.payload.itemId)).toEqual(['item-1', 'item-2'])
    expect(store.value).not.toContain('item-2')

    store.failing = false
    const third = await t.queue.enqueue('list-item.set-checked', tick('item-3'))
    expect(third.durable).toBe(true)
    expect(t.queue.isDurable()).toBe(true)
    expect(store.value).toContain('item-2')
    t.setOnline(true)
    await t.queue.handleOnline()
    expect(t.sent).toHaveLength(3)
  })

  it('falls back to the next store when the current one starts refusing writes', async () => {
    const primary = flakyStore()
    const secondary = flakyStore()
    const store = fallbackQueueStore([primary, secondary])
    const t = setup({ online: false, store })
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(primary.value).toContain('item-1')

    primary.failing = true
    const op = await t.queue.enqueue('list-item.set-checked', tick('item-2'))
    expect(op.durable).toBe(false)
    expect(t.queue.hasStorageReadError()).toBe(true)
    expect(secondary.value).toContain('item-2')
    expect(secondary.value).toContain('item-1')

    // The failed cleanup left a divergent primary copy. A restart must pause
    // instead of resurrecting the stale primary operation.
    primary.failing = false
    await expect(store.read()).rejects.toBeInstanceOf(QueueStorageError)
    expect(primary.value).not.toContain('item-2')
  })

  it('returns to the preferred primary when a recovered fallback later refuses a write', async () => {
    const saved = JSON.stringify({ v: 1, ops: [{ id: 'saved-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: { itemId: 'saved-item', checked: true }, createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] })
    const next = JSON.stringify({ v: 1, ops: [{ id: 'next-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: { itemId: 'next-item', checked: true }, createdAt: 2, state: 'pending', attempts: 0, nextAttemptAt: 0 }] })
    const primary = memoryStore()
    const fallback = memoryStore(saved)
    const primaryWrite = jest.spyOn(primary, 'write')
    fallback.write = jest.fn(async () => {
      throw new Error('fallback write blocked')
    })
    const store = fallbackQueueStore([primary, fallback])

    expect(await store.read()).toBe(saved)
    await expect(store.write(next)).resolves.toBeUndefined()

    expect(primaryWrite).toHaveBeenCalledWith(next)
    expect(primary.value).toBe(next)
    expect(fallback.value).toBeNull()
    expect(await store.read()).toBe(next)
  })

  it('is not durable when every store refuses writes, and never pretends to be', async () => {
    const a = flakyStore()
    const b = flakyStore()
    a.failing = true
    b.failing = true
    const store = fallbackQueueStore([a, b])
    await expect(store.write('x')).rejects.toBeInstanceOf(QueueStorageError)
    const t = setup({ online: false, store })
    const op = await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    expect(op.durable).toBe(false)
    expect(t.queue.isDurable()).toBe(false)
  })

  it('fails closed when readable stores contain divergent snapshots', async () => {
    const primary = memoryStore(JSON.stringify({ v: 1, ops: [] }))
    const secondary = memoryStore(JSON.stringify({ v: 1, ops: [{ id: 'saved-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: { itemId: 'saved-item', checked: true }, createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] }))
    const store = fallbackQueueStore([primary, secondary])

    await expect(store.read()).rejects.toBeInstanceOf(QueueStorageError)
    expect(primary.value).toContain('ops')
    expect(secondary.value).toContain('saved-item')
  })

  it('recovers identical duplicate copies and removes every copy after drain', async () => {
    const raw = JSON.stringify({ v: 1, ops: [] })
    const primary = memoryStore(raw)
    const secondary = memoryStore(raw)
    const store = fallbackQueueStore([primary, secondary])
    const primaryRead = jest.spyOn(primary, 'read')
    const secondaryRead = jest.spyOn(secondary, 'read')
    const t = setup({ online: false, store })

    await t.queue.ready
    expect(primaryRead).toHaveBeenCalled()
    expect(secondaryRead).toHaveBeenCalled()
    await t.queue.enqueue('list-item.set-checked', tick('item-1'))
    t.setOnline(true)
    await t.queue.handleOnline()
    expect(primary.value).toBeNull()
    expect(secondary.value).toBeNull()
  })

  it('does not select a stale primary when it recovers after a readable fallback', async () => {
    const stale = JSON.stringify({ v: 1, ops: [] })
    const saved = JSON.stringify({ v: 1, ops: [{ id: 'saved-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: { itemId: 'saved-item', checked: true }, createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] })
    let primaryReadable = false
    const primary: QueueStore = {
      read: async () => {
        if (!primaryReadable) throw new Error('temporarily unreadable')
        return stale
      },
      write: async () => {},
      remove: async () => {},
    }
    const secondary = memoryStore(saved)
    const store = fallbackQueueStore([primary, secondary])

    expect(await store.read()).toBe(saved)
    primaryReadable = true
    await expect(store.read()).rejects.toBeInstanceOf(QueueStorageError)
    expect(secondary.value).toBe(saved)
  })

  it('keeps fallback authority blocked when an intentional remove cannot clear every copy', async () => {
    const raw = JSON.stringify({ v: 1, ops: [] })
    const primary = memoryStore(raw)
    const secondary = memoryStore(raw)
    secondary.remove = jest.fn(async () => {
      throw new Error('blocked remove')
    })
    const store = fallbackQueueStore([primary, secondary])

    await expect(store.remove()).rejects.toBeInstanceOf(QueueStorageError)
    expect(primary.value).toBeNull()
    expect(secondary.value).toBe(raw)
    await expect(store.read()).rejects.toBeInstanceOf(QueueStorageError)
    await expect(store.write(raw)).rejects.toBeInstanceOf(QueueStorageError)
  })

  it('with no readable store at all, reads fail closed and writes are not durable', async () => {
    const broken: QueueStore = {
      read: async () => {
        throw new Error('blocked')
      },
      write: async () => {
        throw new Error('blocked')
      },
      remove: async () => {
        throw new Error('blocked')
      },
    }
    const store = fallbackQueueStore([broken])
    await expect(store.read()).rejects.toBeInstanceOf(QueueStorageError)
    await expect(store.write('x')).rejects.toBeInstanceOf(QueueStorageError)
    const none = preferredQueueStore(queueLocation({ kind: 'person', userId: 'u1' }), {})
    await expect(none.write('x')).rejects.toBeInstanceOf(QueueStorageError)
  })

  it('does not treat a readable but empty fallback as proof that an unreadable primary is empty', async () => {
    const broken: QueueStore = {
      read: async () => {
        throw new Error('blocked')
      },
      write: async () => {},
      remove: async () => {},
    }
    const empty: QueueStore = {
      read: async () => null,
      write: async () => {},
      remove: async () => {},
    }
    await expect(fallbackQueueStore([broken, empty]).read()).rejects.toBeInstanceOf(QueueStorageError)
  })
})

describe('storage read recovery', () => {
  const personOp = {
    id: 'saved-key-abcdefghijkl',
    action: 'list-item.set-checked',
    v: 1,
    payload: { itemId: 'saved-item', checked: true },
    createdAt: 1,
    state: 'pending',
    attempts: 0,
    nextAttemptAt: 0,
  }
  const deviceOp = {
    id: 'device-key-abcdefghijk',
    action: 'device.list-item.set-checked',
    v: 1,
    payload: { itemId: 'saved-item', checked: true, actingMemberId: 'member-1' },
    createdAt: 1,
    state: 'pending',
    attempts: 0,
    nextAttemptAt: 0,
  }

  function unreadStore(raw: string) {
    let readable = false
    let value: string | null = raw
    const read = jest.fn(async () => {
      if (!readable) throw new Error('temporarily unreadable')
      return value
    })
    const write = jest.fn(async (next: string) => {
      value = next
    })
    const remove = jest.fn(async () => {
      value = null
    })
    return {
      store: { read, write, remove } as QueueStore,
      read,
      write,
      remove,
      raw,
      value: () => value,
      makeReadable: () => {
        readable = true
      },
    }
  }

  it.each([
    {
      namespace: 'person' as const,
      action: personOp.action,
      payload: personOp.payload,
      raw: JSON.stringify({ v: 1, ops: [personOp] }),
    },
    {
      namespace: 'device' as const,
      action: deviceOp.action,
      payload: deviceOp.payload,
      raw: JSON.stringify({ v: 1, ops: [deviceOp] }),
    },
  ])('pauses $namespace queues after an unreadable initial read without overwriting saved bytes', async ({ namespace, action, payload, raw }) => {
    const blocked = unreadStore(raw)
    const t = setup({ namespace, online: true, store: blocked.store })
    await t.queue.ready
    expect(t.queue.hasStorageReadError()).toBe(true)
    expect(t.queue.isDurable()).toBe(false)
    expect(t.queue.diagnostics().durable).toBe(false)
    expect(t.queue.list()).toEqual([])

    await expect(t.queue.enqueue(action as any, payload)).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    await expect(t.queue.retry('saved-key-abcdefghijkl')).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    await expect(t.queue.discard('saved-key-abcdefghijkl')).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    await t.queue.drain()
    await t.queue.handleOnline()

    expect(t.sent).toEqual([])
    expect(blocked.write).not.toHaveBeenCalled()
    expect(blocked.remove).not.toHaveBeenCalled()
    expect(blocked.value()).toBe(raw)
  })

  it('serializes explicit read retries, rehydrates the original operation and replays its key/body once', async () => {
    const raw = JSON.stringify({ v: 1, ops: [personOp] })
    const blocked = unreadStore(raw)
    const t = setup({ store: blocked.store, online: true })
    await t.queue.ready
    blocked.makeReadable()

    const first = t.queue.retryStorageRead()
    const second = t.queue.retryStorageRead()
    await Promise.all([first, second])

    expect(blocked.read).toHaveBeenCalledTimes(2)
    expect(t.queue.hasStorageReadError()).toBe(false)
    expect(t.sent).toEqual([
      {
        method: 'PATCH',
        path: '/api/lists/items/update',
        body: { itemId: 'saved-item', checked: true },
        idempotencyKey: personOp.id,
      },
    ])
    expect(t.queue.list()).toEqual([])
    await t.queue.drain()
    expect(t.sent).toHaveLength(1)
  })

  it('keeps a compatible future container quarantined after a successful retry read', async () => {
    const future = JSON.stringify({ v: 2, ops: [personOp] })
    const blocked = unreadStore(future)
    const t = setup({ store: blocked.store, online: true })
    await t.queue.ready
    blocked.makeReadable()
    await t.queue.retryStorageRead()

    expect(t.queue.hasStorageReadError()).toBe(false)
    expect(t.queue.requiresCompatibleClient()).toBe(true)
    expect(t.queue.list()).toEqual([])
    expect(t.sent).toEqual([])
    expect(blocked.write).not.toHaveBeenCalled()
    expect(blocked.remove).not.toHaveBeenCalled()
    await expect(t.queue.enqueue('list-item.set-checked', tick('new'))).rejects.toMatchObject({ code: 'COMPATIBLE_CLIENT_REQUIRED' })
    expect(blocked.value()).toBe(future)
  })

  it('remains paused when explicit recovery still cannot read and clear can intentionally purge it', async () => {
    const raw = JSON.stringify({ v: 1, ops: [personOp] })
    const blocked = unreadStore(raw)
    const t = setup({ store: blocked.store, online: true })
    await t.queue.ready
    await Promise.all([t.queue.retryStorageRead(), t.queue.retryStorageRead()])
    expect(t.queue.hasStorageReadError()).toBe(true)
    expect(blocked.read).toHaveBeenCalledTimes(2)
    expect(blocked.write).not.toHaveBeenCalled()
    expect(blocked.remove).not.toHaveBeenCalled()
    expect(blocked.value()).toBe(raw)

    await t.queue.clear()
    expect(blocked.remove).toHaveBeenCalledTimes(1)
    expect(t.queue.hasStorageReadError()).toBe(false)
    expect(t.queue.list()).toEqual([])
  })

  it('does not rehydrate from a retry that finishes after dispose', async () => {
    const raw = JSON.stringify({ v: 1, ops: [personOp] })
    let reads = 0
    let resolve!: (value: string) => void
    const write = jest.fn()
    const remove = jest.fn()
    const read = jest.fn(async () => {
      reads++
      if (reads === 1) throw new Error('blocked')
      return new Promise<string>((r) => {
        resolve = r
      })
    })
    const queue = createOfflineQueue({
      store: { read, write, remove },
      send: async () => ({ status: 200, body: null }),
      now: () => 100,
      random: () => 0.5,
      newKey: () => 'new-key-abcdefghijkl',
      isOnline: () => true,
      setTimer: () => null,
      clearTimer: () => {},
    })
    await queue.ready
    const retry = queue.retryStorageRead()
    await flush()
    queue.dispose()
    resolve(raw)
    await retry
    expect(queue.list()).toEqual([])
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('pauses after a successful send cannot remove its persisted copy', async () => {
    const raw = JSON.stringify({ v: 1, ops: [{ id: 'saved-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: { itemId: 'saved-item', checked: true }, createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] })
    const remove = jest.fn(async () => {
      throw new Error('blocked cleanup')
    })
    const store: QueueStore = {
      read: async () => raw,
      write: async () => {},
      remove,
    }
    const t = setup({ store, online: true })
    await t.queue.ready
    await t.queue.drain()

    expect(t.sent).toHaveLength(1)
    expect(t.queue.list()).toEqual([])
    expect(t.queue.hasStorageReadError()).toBe(true)
    expect(t.queue.isDurable()).toBe(false)
    expect(t.timers).toEqual([])
    await expect(t.queue.enqueue('list-item.set-checked', tick('new'))).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    await t.queue.drain()
    expect(t.sent).toHaveLength(1)
  })

  it('blocks new work when an intentional purge cannot remove saved storage', async () => {
    const raw = JSON.stringify({ v: 1, ops: [{ id: 'saved-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: { itemId: 'saved-item', checked: true }, createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] })
    const remove = jest.fn(async () => {
      throw new Error('blocked purge')
    })
    const store: QueueStore = {
      read: async () => raw,
      write: async () => {},
      remove,
    }
    const t = setup({ store, online: true })
    await t.queue.ready
    await t.queue.clear()

    expect(remove).toHaveBeenCalledTimes(1)
    expect(t.queue.hasStorageReadError()).toBe(true)
    await expect(t.queue.enqueue('list-item.set-checked', tick('new'))).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    await t.queue.drain()
    expect(t.sent).toEqual([])
  })
})

// #274: the shared tablet's queue variant (SHARED_DEVICE.md §9.2).
describe('device queue variant', () => {
  const deviceTick = (itemId: string, checked = true) => ({ itemId, checked, actingMemberId: 'member-1' })

  it('sends a tick to the device route with the picked member and the key as Idempotency-Key', async () => {
    const t = setup({ namespace: 'device' })
    const op = await t.queue.enqueue('device.list-item.set-checked', { ...deviceTick('item-1'), content: 'Secret milk' })
    await flush()
    expect(t.sent).toEqual([
      {
        method: 'PATCH',
        path: '/api/device/lists/items/item-1',
        body: { checked: true, actingMemberId: 'member-1' },
        idempotencyKey: op.id,
      },
    ])
    expect(t.queue.list()).toEqual([])
    expect((t.store as any).value).toBeNull()
  })

  it('a device queue refuses person actions and a person queue refuses device actions', async () => {
    const device = setup({ namespace: 'device', online: false })
    await expect(device.queue.enqueue('list-item.set-checked', { itemId: 'x', checked: true })).rejects.toMatchObject({
      code: 'NOT_QUEUEABLE',
    })
    const person = setup({ online: false })
    await expect(person.queue.enqueue('device.list-item.set-checked', deviceTick('x'))).rejects.toMatchObject({
      code: 'NOT_QUEUEABLE',
    })
  })

  it('requires a well-formed actingMemberId', async () => {
    const t = setup({ namespace: 'device', online: false })
    for (const bad of [{ itemId: 'x', checked: true }, { itemId: 'x', checked: true, actingMemberId: 'a b' }]) {
      await expect(t.queue.enqueue('device.list-item.set-checked', bad)).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    }
  })

  it('drops stored operations of the other namespace on load', () => {
    const stored = serializeQueue([
      {
        id: 'key-0001-abcdefghijkl',
        action: 'list-item.set-checked',
        v: 1,
        target: 'list-item:a',
        payload: { itemId: 'a', checked: true },
        createdAt: 1,
        state: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
      },
      {
        id: 'key-0002-abcdefghijkl',
        action: 'device.list-item.set-checked',
        v: 1,
        target: 'list-item:b',
        payload: { itemId: 'b', checked: true, actingMemberId: 'm' },
        createdAt: 1,
        state: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
      },
    ])
    expect(parseStoredQueue(stored, 'device').ops.filter(isCheckedOperation).map((o) => o.payload.itemId)).toEqual(['b'])
    expect(parseStoredQueue(stored, 'device').dropped).toBe(1)
    expect(parseStoredQueue(stored).ops.filter(isCheckedOperation).map((o) => o.payload.itemId)).toEqual(['a'])
  })

  it('a terminal device answer (401) drops the whole queue, a conflict stays visible', async () => {
    const t = setup({
      namespace: 'device',
      replies: [{ status: 404, body: { error: { code: 'NOT_FOUND' } } }],
    })
    await t.queue.enqueue('device.list-item.set-checked', deviceTick('gone'))
    await flush()
    expect(t.queue.list()[0]).toMatchObject({ state: 'conflict', lastError: 'NOT_FOUND' })

    const revoked = setup({ namespace: 'device', replies: [{ status: 401, body: { error: { code: 'DEVICE_REVOKED' } } }] })
    await revoked.queue.enqueue('device.list-item.set-checked', deviceTick('a'))
    await flush()
    expect(revoked.queue.list()).toEqual([])
    expect(revoked.events.some((e) => e.type === 'auth-lost')).toBe(true)
  })
})

// #274: a device purge while a send is in flight must not write the queue back.
describe('abandon (device purge)', () => {
  it('drops the in-flight operation and never persists again', async () => {
    const store = memoryStore()
    const writes: string[] = []
    const write = store.write
    store.write = async (v: string) => {
      writes.push(v)
      await write(v)
    }
    let release!: (r: { status: number; body: unknown }) => void
    const queue = createOfflineQueue({
      namespace: 'device',
      store,
      send: () => new Promise((resolve) => (release = resolve)),
      now: () => 1_000_000,
      random: () => 0.5,
      newKey: () => 'key-0001-abcdefghijkl',
      isOnline: () => true,
      setTimer: () => 0,
      clearTimer: () => undefined,
    })
    await queue.enqueue('device.list-item.set-checked', { itemId: 'item-1', checked: true, actingMemberId: 'm' })
    await flush()
    expect(queue.list()[0].state).toBe('syncing')

    // The purge deletes the stored queue, then the queue is abandoned...
    store.value = null
    const before = writes.length
    queue.abandon()
    expect(queue.list()).toEqual([])
    // ...and the answer that arrives afterwards (the kill-switch 404) changes nothing.
    release({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    await flush()
    expect(writes.length).toBe(before)
    expect(store.value).toBeNull()
    expect(queue.list()).toEqual([])
  })

  it('orders abandoned cleanup before a replacement queue writes the same store', async () => {
    let releaseWrite!: () => void
    let writeStarted!: () => void
    const writeReady = new Promise<void>((resolve) => { writeStarted = resolve })
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
    let value: string | null = null
    let writes = 0
    const store: QueueStore = {
      read: async () => value,
      write: async (next) => {
        writes++
        if (writes === 1) {
          writeStarted()
          await writeGate
        }
        value = next
      },
      remove: async () => { value = null },
    }
    const deps = (newKey: string): OfflineQueueDeps => ({
      store,
      send: async () => ({ status: 200, body: null }),
      now: () => 1000,
      random: () => 0.5,
      newKey: () => newKey,
      isOnline: () => false,
      setTimer: () => null,
      clearTimer: () => {},
    })
    const retired = createOfflineQueue(deps('retired-key-abcdefghijkl'))
    const oldEnqueue = retired.enqueue('list-item.set-checked', tick('old'))
    await writeReady
    retired.abandon()

    const replacement = createOfflineQueue(deps('replacement-key-abcdefghijkl'))
    const newEnqueue = replacement.enqueue('list-item.set-checked', tick('new'))
    releaseWrite()
    await Promise.all([oldEnqueue, newEnqueue])
    expect(value).toContain('"itemId":"new"')
    expect(value).toContain('replacement-key-abcdefghijkl')
    expect(value).not.toContain('old')
  })

  it('waits for abandoned cleanup before a replacement queue reads the store', async () => {
    const oldRaw = JSON.stringify({ v: 1, ops: [{ id: 'old-key-abcdefghijkl', action: 'list-item.set-checked', v: 1, payload: tick('old'), createdAt: 1, state: 'pending', attempts: 0, nextAttemptAt: 0 }] })
    let value: string | null = oldRaw
    let releaseRemove!: () => void
    let removeStarted!: () => void
    const removeGate = new Promise<void>((resolve) => { releaseRemove = resolve })
    const removeReady = new Promise<void>((resolve) => { removeStarted = resolve })
    const read = jest.fn(async () => value)
    const store: QueueStore = {
      read,
      write: async (next) => { value = next },
      remove: async () => {
        removeStarted()
        await removeGate
        value = null
      },
    }
    const deps = (newKey: string): OfflineQueueDeps => ({
      store,
      send: async () => ({ status: 200, body: null }),
      now: () => 1000,
      random: () => 0.5,
      newKey: () => newKey,
      isOnline: () => false,
      setTimer: () => null,
      clearTimer: () => {},
    })
    const retired = createOfflineQueue(deps('retired-key-abcdefghijkl'))
    await retired.ready
    retired.abandon()
    await removeReady

    const replacement = createOfflineQueue(deps('replacement-key-abcdefghijkl'))
    const replacementReady = replacement.ready
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    releaseRemove()
    await replacementReady
    expect(read).toHaveBeenCalledTimes(2)
    expect(replacement.list()).toEqual([])

    await replacement.enqueue('list-item.set-checked', tick('new'))
    expect(value).toContain('"itemId":"new"')
    expect(value).not.toContain('"itemId":"old"')
  })
})

describe('content-free sync diagnostics', () => {
  it('reports offline depth, state and durability without identifiers or content', async () => {
    const t = setup({ online: false, store: { read: async () => null, write: async () => { throw Error('blocked') }, remove: async () => {} } })
    await t.queue.enqueue('list-item.set-checked', { itemId: 'private-item-identifier', checked: true, name: 'PRIVATE GROCERY TEXT', token: 'PRIVATE TOKEN' })
    const report = t.queue.diagnostics()
    expect(report).toEqual({ version: 1, depth: 1, states: { pending: 1, syncing: 0, failed: 0, conflict: 0 }, durable: false, dropped: 0, replay: { attempts: 0, completed: 0, successes: 0, failures: 0, conflicts: 0 }, rates: { success: null, failure: null, conflict: null } })
    expect(JSON.stringify(report)).not.toMatch(/private-item|PRIVATE|key-|itemId|payload|target|createdAt|lastError/)
    report.states.pending = 999
    report.replay.attempts = 999
    expect(t.queue.diagnostics().states.pending).toBe(1)
    expect(t.queue.diagnostics().replay.attempts).toBe(0)
  })

  it('counts completed sends, including retry failure and conflict, without server bodies', async () => {
    const t = setup({ online: false, replies: ['network', { status: 409, body: { error: { code: 'CONFLICT', message: 'PRIVATE SERVER CONTENT' } } }, { status: 200, body: { item: 'PRIVATE SUCCESS BODY' } }] })
    await t.queue.enqueue('list-item.set-checked', tick('a'))
    t.setOnline(true)
    await t.queue.handleOnline()
    expect(t.queue.diagnostics().replay).toEqual({ attempts: 1, completed: 1, successes: 0, failures: 1, conflicts: 0 })
    await t.queue.handleOnline()
    expect(t.queue.diagnostics().states.conflict).toBe(1)
    await t.queue.retry(t.queue.list()[0].id)
    await t.queue.drain()
    const d = t.queue.diagnostics()
    expect(d.depth).toBe(0)
    expect(d.replay).toEqual({ attempts: 3, completed: 3, successes: 1, failures: 2, conflicts: 1 })
    expect(d.rates).toEqual({ success: 1 / 3, failure: 2 / 3, conflict: 1 / 3 })
    expect(JSON.stringify(d)).not.toMatch(/PRIVATE|key-|CONFLICT/)
    expect(JSON.stringify(t.store)).not.toContain('replay')
  })

  it('counts load cleanup and resets on clear, auth loss and disposal', async () => {
    const corrupt = setup({ store: memoryStore('{broken') })
    await corrupt.queue.ready
    expect(corrupt.queue.diagnostics().dropped).toBeGreaterThan(0)
    await corrupt.queue.clear()
    expect(corrupt.queue.diagnostics().dropped).toBe(0)
    const t = setup({ replies: [{ status: 401 }] })
    await t.queue.enqueue('list-item.set-checked', tick('a'))
    await t.queue.drain()
    expect(t.queue.diagnostics().replay.attempts).toBe(0)
    expect(t.queue.diagnostics().depth).toBe(0)
    const q = setup({ online: false })
    await q.queue.enqueue('list-item.set-checked', tick('b'))
    q.queue.dispose()
    expect(q.queue.diagnostics().depth).toBe(0)
  })

  it('does not attribute an old in-flight response to a reset report', async () => {
    let resolve!: (v: { status: number; body: unknown }) => void
    const queue = createOfflineQueue({ store: memoryStore(), send: () => new Promise(r => { resolve = r }), now: () => 1000, random: () => 0, newKey: () => 'diagnostics-abcdefghijkl', isOnline: () => true, setTimer: () => null, clearTimer: () => {} })
    await queue.enqueue('list-item.set-checked', tick('a'))
    await flush()
    expect(queue.diagnostics().replay.attempts).toBe(1)
    queue.resetDiagnostics()
    resolve({ status: 200, body: { private: 'DO NOT REPORT' } })
    await queue.drain()
    expect(queue.diagnostics().replay).toEqual({ attempts: 0, completed: 0, successes: 0, failures: 0, conflicts: 0 })
    expect(queue.diagnostics().depth).toBe(0)
  })
})

describe('bounded device grocery creates', () => {
  const add = { listId: 'list-a', content: 'Milk', actingMemberId: 'member-a' }
  it('accepts only minimal validated grocery payloads in the device namespace', async () => {
    const t = setup({ namespace: 'device', online: false })
    await t.queue.enqueue('device.list-item.add', { ...add, content: '  Milk  ', notes: 'PRIVATE NOTES', token: 'SECRET', price: 99 })
    expect(t.queue.list()[0].payload).toEqual(add)
    const stored = (t.store as ReturnType<typeof memoryStore>).value!
    expect(stored).not.toMatch(/PRIVATE|SECRET|price|notes/)
    expect(parseStoredQueue(stored).ops).toEqual([])
    const person = setup({ online: false })
    await expect(person.queue.enqueue('device.list-item.add', add)).rejects.toMatchObject({ code: 'NOT_QUEUEABLE' })
    for (const payload of [{ ...add, listId: '../foreign' }, { ...add, actingMemberId: '' }, { ...add, content: ' ' }, { ...add, content: 'x'.repeat(201) }]) await expect(t.queue.enqueue('device.list-item.add', payload)).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(JSON.stringify(t.queue.diagnostics())).not.toMatch(/Milk|list-a|member-a/)
  })
  it('preserves separate identical adds and their unique targets across a restart', async () => {
    const t = setup({ namespace: 'device', online: false })
    const first = await t.queue.enqueue('device.list-item.add', add)
    const second = await t.queue.enqueue('device.list-item.add', add)
    expect(first.id).not.toBe(second.id)
    expect(t.queue.list()).toHaveLength(2)
    expect(first.target).not.toBe(second.target)
    const stored = JSON.parse((t.store as ReturnType<typeof memoryStore>).value!)
    stored.ops[0].target = stored.ops[1].target
    const restored = parseStoredQueue(JSON.stringify(stored), 'device').ops
    expect(restored.map(o => o.target)).toEqual([first.target, second.target])
  })
  it('replays an uncertain create after restart with the original body, member and key', async () => {
    const t = setup({ namespace: 'device', replies: ['network'] })
    const op = await t.queue.enqueue('device.list-item.add', add)
    await t.queue.drain()
    const stored = (t.store as ReturnType<typeof memoryStore>).value!
    t.queue.dispose()
    const restarted = setup({ namespace: 'device', store: memoryStore(stored), now: t.now + 10000 })
    await restarted.queue.drain()
    expect(restarted.sent).toEqual([{ method: 'POST', path: '/api/device/lists/list-a/items', body: { content: 'Milk', actingMemberId: 'member-a' }, idempotencyKey: op.id }])
    expect(restarted.queue.list()).toEqual([])
  })
  it('does not renew an expired create or replace a rejected reused key', async () => {
    const t = setup({ namespace: 'device', online: false })
    const op = await t.queue.enqueue('device.list-item.add', add)
    await t.advance(QUEUE_MAX_AGE_MS + 1)
    t.setOnline(true)
    await t.queue.drain()
    await t.queue.retry(op.id)
    await t.queue.drain()
    expect(t.sent).toEqual([])
    expect(t.queue.list()[0]).toMatchObject({ id: op.id, createdAt: op.createdAt, state: 'failed', lastError: 'EXPIRED' })
    const reused = setup({ namespace: 'device', replies: [{ status: 422, body: { error: { code: 'IDEMPOTENCY_KEY_REUSED' } } }] })
    const rejected = await reused.queue.enqueue('device.list-item.add', add)
    await reused.queue.drain()
    await reused.queue.retry(rejected.id)
    expect(reused.sent).toHaveLength(1)
    expect(reused.queue.list()[0].id).toBe(rejected.id)
  })
  it('does not rehydrate or write a purged queue when an initial storage read arrives late', async () => {
    const t = setup({ namespace: 'device', online: false })
    await t.queue.enqueue('device.list-item.add', add)
    const raw = (t.store as ReturnType<typeof memoryStore>).value!
    let resolve!: (value: string) => void
    const write = jest.fn(), remove = jest.fn()
    const late = setup({ namespace: 'device', store: { read: () => new Promise(r => { resolve = r }), write, remove } })
    await flush()
    late.queue.abandon()
    resolve(raw)
    await late.queue.ready
    await late.queue.drain()
    expect(late.queue.list()).toEqual([])
    expect(late.sent).toEqual([])
    expect(write).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe('minimal personal grocery creates', () => {
  const add = { listId: 'list-a', content: 'Milk' }
  it('minimises personal payload and refuses cross-namespace storage/replay', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.grocery-add', { ...add, content: '  Milk  ', notes: 'PRIVATE', actingMemberId: 'foreign', token: 'SECRET' })
    expect(t.queue.list()[0].payload).toEqual(add)
    const raw = (t.store as ReturnType<typeof memoryStore>).value!
    expect(raw).not.toMatch(/PRIVATE|SECRET|actingMemberId|notes/)
    expect(parseStoredQueue(raw, 'device').ops).toEqual([])
    const device = setup({ namespace: 'device', online: false })
    await expect(device.queue.enqueue('list-item.grocery-add', add)).rejects.toMatchObject({ code: 'NOT_QUEUEABLE' })
    for (const payload of [{ ...add, listId: '../x' }, { ...add, content: ' ' }, { ...add, content: 'x'.repeat(501) }])
      await expect(t.queue.enqueue('list-item.grocery-add', payload)).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
  })
  it('keeps an optional quantity above 1 from a several-items add and drops a quantity of 1', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('list-item.grocery-add', { ...add, content: 'Bread', quantity: 2 })
    await t.queue.enqueue('list-item.grocery-add', { ...add, quantity: 1 })
    expect(t.queue.list().map(op => op.payload)).toEqual([{ ...add, content: 'Bread', quantity: 2 }, add])
    for (const quantity of [0, 2.5, 10000, '2'])
      await expect(t.queue.enqueue('list-item.grocery-add', { ...add, quantity })).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    t.setOnline(true); await t.queue.drain()
    expect(t.sent.map(x => x.body)).toEqual([{ ...add, content: 'Bread', quantity: 2 }, add])
  })
  it('preserves separate same-text intents and uncertain same-key/body replay after restart', async () => {
    const t = setup({ replies: ['network'], online: false })
    const first = await t.queue.enqueue('list-item.grocery-add', add)
    const second = await t.queue.enqueue('list-item.grocery-add', add)
    expect(first.target).not.toBe(second.target)
    t.setOnline(true); await t.queue.drain()
    const raw = (t.store as ReturnType<typeof memoryStore>).value!
    t.queue.dispose()
    const restarted = setup({ store: memoryStore(raw), now: t.now + 10000 })
    await restarted.queue.drain()
    expect(restarted.sent[0]).toEqual({ method: 'POST', path: '/api/lists/items/grocery-add', body: add, idempotencyKey: first.id })
    expect(restarted.sent.map(x => x.idempotencyKey)).toEqual([first.id, second.id])
  })
  it('never renews expired or rejected create keys and clears submitted text on terminal auth', async () => {
    const t = setup({ online: false })
    const op = await t.queue.enqueue('list-item.grocery-add', add)
    await t.advance(QUEUE_MAX_AGE_MS + 1); t.setOnline(true)
    await t.queue.drain(); await t.queue.retry(op.id)
    expect(t.sent).toEqual([])
    expect(t.queue.list()[0]).toMatchObject({ id: op.id, createdAt: op.createdAt, state: 'failed', lastError: 'EXPIRED' })
    const reused = setup({ replies: [{ status: 422, body: { error: { code: 'IDEMPOTENCY_KEY_REUSED' } } }] })
    const key = (await reused.queue.enqueue('list-item.grocery-add', add)).id
    await reused.queue.drain(); await reused.queue.retry(key)
    expect(reused.sent).toHaveLength(1); expect(reused.queue.list()[0].id).toBe(key)
    const auth = setup({ replies: [{ status: 401 }] })
    await auth.queue.enqueue('list-item.grocery-add', add); await auth.queue.drain()
    expect(auth.queue.list()).toEqual([])
    expect((auth.store as ReturnType<typeof memoryStore>).value).toBeNull()
  })
})

describe('chore.complete (kid home offline tick)', () => {
  const done = (choreId = 'chore-1', completionEpoch = 3) => ({ choreId, assignedTo: 'kid-1', completionEpoch })

  it('keeps only the chore id and what the child saw, and sends them as preconditions with the key', async () => {
    const t = setup({ online: false })
    const op = await t.queue.enqueue('chore.complete', { ...done(), title: 'Secret chore', photoUrl: 'x.png' })
    expect(op.payload).toEqual(done())
    expect((t.store as ReturnType<typeof memoryStore>).value).not.toMatch(/Secret|photo/)
    t.setOnline(true)
    await t.queue.handleOnline()
    expect(t.sent).toEqual([
      {
        method: 'POST',
        path: '/api/chores/complete',
        body: { choreId: 'chore-1', expected: { assignedTo: 'kid-1', completionEpoch: 3 } },
        idempotencyKey: op.id,
      },
    ])
    expect(t.events.some((e) => e.type === 'synced' && e.op.id === op.id)).toBe(true)
    expect(t.queue.list()).toHaveLength(0)
  })

  it('validates the payload', async () => {
    const { queue } = setup({ online: false })
    for (const bad of [
      { choreId: 'c' },
      { choreId: 'c', assignedTo: 'k' },
      { choreId: 'a b', assignedTo: 'k', completionEpoch: 0 },
      { choreId: 'c', assignedTo: '', completionEpoch: 0 },
      { choreId: 'c', assignedTo: 'k', completionEpoch: -1 },
      { choreId: 'c', assignedTo: 'k', completionEpoch: 1.5 },
      { choreId: 'c', assignedTo: 'k', completionEpoch: '2' },
      null,
    ]) {
      await expect(queue.enqueue('chore.complete', bad)).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    }
  })

  it('a second tap on the same chore replaces the first (one intent per chore)', async () => {
    const t = setup({ online: false })
    await t.queue.enqueue('chore.complete', done('chore-1', 3))
    const second = await t.queue.enqueue('chore.complete', done('chore-1', 3))
    await t.queue.enqueue('chore.complete', done('chore-2', 0))
    expect(t.queue.list().map((o) => o.id)).toEqual([second.id, expect.any(String)])
  })

  it('a lost response retries with the same key; a server refusal is final, never retried', async () => {
    const t = setup({
      replies: [
        'network',
        { status: 200, body: { success: true, choreId: 'chore-1' } },
        { status: 409, body: { error: { code: 'CHORE_CHANGED_SINCE_QUEUED', retryable: false } } },
        { status: 409, body: { error: { code: 'CHORE_REASSIGNED', retryable: false } } },
        { status: 404, body: { error: 'Chore not found' } },
      ],
    })
    const first = await t.queue.enqueue('chore.complete', done('chore-1'))
    await flush()
    await t.advance(RETRY_MAX_DELAY_MS)
    expect(t.sent.map((s) => s.idempotencyKey)).toEqual([first.id, first.id])
    expect(t.queue.list()).toHaveLength(0)

    await t.queue.enqueue('chore.complete', done('chore-2'))
    await t.queue.enqueue('chore.complete', done('chore-3'))
    await t.queue.enqueue('chore.complete', done('chore-4'))
    await flush()
    expect(t.queue.list().map((o) => [o.payload, o.state, o.lastError])).toEqual([
      [done('chore-2'), 'conflict', 'CHORE_CHANGED_SINCE_QUEUED'],
      [done('chore-3'), 'conflict', 'CHORE_REASSIGNED'],
      [done('chore-4'), 'conflict', 'NOT_FOUND'],
    ])
    const sends = t.sent.length
    await t.advance(RETRY_MAX_DELAY_MS * 4)
    expect(t.sent).toHaveLength(sends)
  })

  it('is a person action only: the shared tablet queue refuses it', async () => {
    const { queue } = setup({ online: false, namespace: 'device' })
    await expect(queue.enqueue('chore.complete', done())).rejects.toMatchObject({ code: 'NOT_QUEUEABLE' })
  })
})
