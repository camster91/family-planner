'use client'

import * as React from 'react'
import { getPersonQueue } from '@/lib/person-queue-browser'
import {
  PERSON_QUEUE_PREFIX,
  QueueError,
  isChoreCompleteOperation,
  type ChoreCompleteOperation,
  type OfflineQueue,
} from '@/lib/offline-queue'

/** What the kid home knows about a chore when it is ticked. */
export interface QueueableChore {
  id: string
  assigned_to?: string | null
  preparation_epoch?: number | null
}

export type QueueCompletionResult = 'queued' | 'unavailable' | 'full'

/**
 * Content-free hint that this browser holds queued chore ticks for `userId`,
 * so the kid home wakes the queue after a reload. It lives in the person queue
 * namespace, which sign-out clears (clearPersonQueues).
 */
export const choreQueueHintKey = (userId: string) => `${PERSON_QUEUE_PREFIX}${userId}:chore-hint`

function readHint(userId: string): boolean {
  try {
    return window.localStorage.getItem(choreQueueHintKey(userId)) === '1'
  } catch {
    return false
  }
}

function writeHint(userId: string, on: boolean) {
  try {
    if (on) window.localStorage.setItem(choreQueueHintKey(userId), '1')
    else window.localStorage.removeItem(choreQueueHintKey(userId))
  } catch {
    // Blocked storage: the queue still syncs while this page is open.
  }
}

/**
 * Offline "mark done" for the kid home (#162, OFFLINE_SYNC.md
 * "chore.complete"). Wraps the signed-in person's queue:
 *
 * - `queueCompletion` queues the tick with what the child saw (assignee and
 *   completion epoch), so the server can refuse a stale replay;
 * - `savedIds` are chores waiting to sync ("Saved, will sync"), including
 *   ones restored from storage after a reload;
 * - a synced replay calls `onSynced`; a refused or failed one is discarded
 *   (it never retries forever) and reported to `onRefused` with its code;
 * - an operation the queue holds for review after a crash is retried: a
 *   completion replay is safe (stored receipt plus server preconditions).
 *
 * The queue is only opened once a tick was queued here (or a hint says one
 * is waiting from before a reload), so an always-online kid home sends
 * nothing extra.
 */
export function useChoreCompletionSync(
  userId: string | undefined,
  handlers: {
    onSynced: (choreId: string) => void
    onRefused: (choreId: string, code: string | undefined) => void
  },
) {
  const [ops, setOps] = React.useState<ChoreCompleteOperation[]>([])
  const handlersRef = React.useRef(handlers)
  handlersRef.current = handlers
  const attached = React.useRef<{ userId: string; queue: OfflineQueue; detach: () => void } | null>(null)

  const attach = React.useCallback((): OfflineQueue | null => {
    if (!userId || typeof window === 'undefined') return null
    if (attached.current?.userId === userId) return attached.current.queue
    attached.current?.detach()
    attached.current = null
    let queue: OfflineQueue
    try {
      queue = getPersonQueue(userId)
    } catch {
      return null
    }
    let active = true
    const settled = new Set<string>()
    const settle = () => {
      if (!active) return
      const mine = queue.list().filter(isChoreCompleteOperation)
      for (const op of mine) {
        if (op.state !== 'failed' && op.state !== 'conflict') continue
        if (settled.has(op.id)) continue
        settled.add(op.id)
        if (op.lastError === 'QUEUE_REVIEW_REQUIRED') {
          void queue.retry(op.id).catch(() => {})
          continue
        }
        void queue.discard(op.id).catch(() => {})
        handlersRef.current.onRefused(op.payload.choreId, op.lastError)
      }
      const waiting = queue
        .list()
        .filter(isChoreCompleteOperation)
        .filter((op) => op.state === 'pending' || op.state === 'syncing')
      if (waiting.length === 0 && !queue.hasStorageReadError()) writeHint(userId, false)
      setOps(waiting)
    }
    const unsubscribe = queue.subscribe((event) => {
      if (!active) return
      if (event.type === 'synced' && isChoreCompleteOperation(event.op))
        handlersRef.current.onSynced(event.op.payload.choreId)
      settle()
    })
    void queue.ready.then(settle)
    attached.current = {
      userId,
      queue,
      detach: () => {
        active = false
        unsubscribe()
      },
    }
    return queue
  }, [userId])

  React.useEffect(() => {
    if (userId && readHint(userId)) attach()
    return () => {
      attached.current?.detach()
      attached.current = null
      setOps([])
    }
  }, [userId, attach])

  const savedIds = React.useMemo(
    () => new Set(ops.map((op) => op.payload.choreId)),
    [ops],
  )

  const queueCompletion = React.useCallback(
    async (chore: QueueableChore): Promise<QueueCompletionResult> => {
      if (
        !userId ||
        typeof chore.assigned_to !== 'string' ||
        typeof chore.preparation_epoch !== 'number'
      )
        return 'unavailable'
      const queue = attach()
      if (!queue) return 'unavailable'
      try {
        writeHint(userId, true)
        await queue.enqueue('chore.complete', {
          choreId: chore.id,
          assignedTo: chore.assigned_to,
          completionEpoch: chore.preparation_epoch,
        })
        return 'queued'
      } catch (error) {
        if (error instanceof QueueError && error.code === 'QUEUE_FULL') return 'full'
        return 'unavailable'
      }
    },
    [userId, attach],
  )

  /** Undo before it synced: drop the queued tick. False once it is in flight or sent. */
  const cancel = React.useCallback(async (choreId: string): Promise<boolean> => {
    const queue = attached.current?.queue
    if (!queue) return false
    const op = queue
      .list()
      .find((o) => isChoreCompleteOperation(o) && o.payload.choreId === choreId)
    if (!op || op.state === 'syncing') return false
    await queue.discard(op.id)
    return !queue.list().some((o) => o.id === op.id)
  }, [])

  return { savedIds, queueCompletion, cancel }
}
