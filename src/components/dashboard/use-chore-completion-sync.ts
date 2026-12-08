'use client'

import * as React from 'react'
import { getPersonQueue } from '@/lib/person-queue-browser'
import {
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

function findOp(queue: OfflineQueue, choreId: string): ChoreCompleteOperation | undefined {
  return queue
    .list()
    .filter(isChoreCompleteOperation)
    .find((o) => o.payload.choreId === choreId)
}

/**
 * Offline "mark done" for the kid home (#162, OFFLINE_SYNC.md
 * "chore.complete"). Wraps the signed-in person's queue, opened when the page
 * mounts (like the grocery list, useListItemSync): the queue confirms its
 * owner with the server once while online, so it can save work offline later,
 * and it replays anything saved before a reload.
 *
 * - `queueCompletion` queues the tick with what the child saw (assignee and
 *   completion epoch), so the server can refuse a stale replay;
 * - `savedIds` are chores waiting to sync ("Saved, will sync"), including
 *   ones restored from storage after a reload;
 * - a synced replay calls `onSynced`; a refused or failed one is discarded
 *   (it never retries forever) and reported to `onRefused` with its code;
 * - an operation the queue holds for review after a crash is retried: a
 *   completion replay is safe (stored receipt plus server preconditions).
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
  React.useLayoutEffect(() => {
    handlersRef.current = handlers
  })
  const queueRef = React.useRef<OfflineQueue | null>(null)

  React.useEffect(() => {
    if (!userId || typeof window === 'undefined') return
    let queue: OfflineQueue
    try {
      queue = getPersonQueue(userId)
    } catch {
      return
    }
    queueRef.current = queue
    let active = true
    const settled = new Set<string>()
    const settle = () => {
      if (!active) return
      for (const op of queue.list().filter(isChoreCompleteOperation)) {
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
      setOps(
        queue
          .list()
          .filter(isChoreCompleteOperation)
          .filter((op) => op.state === 'pending' || op.state === 'syncing'),
      )
    }
    const unsubscribe = queue.subscribe((event) => {
      if (!active) return
      if (event.type === 'synced' && isChoreCompleteOperation(event.op))
        handlersRef.current.onSynced(event.op.payload.choreId)
      settle()
    })
    void queue.ready.then(settle)
    return () => {
      active = false
      unsubscribe()
      if (queueRef.current === queue) queueRef.current = null
      setOps([])
    }
  }, [userId])

  const savedIds = React.useMemo(
    () => new Set(ops.map((op) => op.payload.choreId)),
    [ops],
  )

  const queueCompletion = React.useCallback(
    async (chore: QueueableChore): Promise<QueueCompletionResult> => {
      const queue = queueRef.current
      if (
        !queue ||
        typeof chore.assigned_to !== 'string' ||
        typeof chore.preparation_epoch !== 'number'
      )
        return 'unavailable'
      try {
        const op = await queue.enqueue('chore.complete', {
          choreId: chore.id,
          assignedTo: chore.assigned_to,
          completionEpoch: chore.preparation_epoch,
        })
        // Storage refused the write: the tick would live only in this page and
        // vanish when it closes. Never promise "Saved on this device" for it;
        // drop it so the kid sees the tick did not stick and can try again.
        if (!op.durable) {
          await queue.discard(op.id).catch(() => {})
          return 'unavailable'
        }
        return 'queued'
      } catch (error) {
        if (error instanceof QueueError && error.code === 'QUEUE_FULL') return 'full'
        return 'unavailable'
      }
    },
    [],
  )

  /**
   * Undo before it was ever sent: drop the queued tick. False once any attempt
   * was made (a retry after a lost response may already have completed it on
   * the server), so the caller takes the server undo path instead.
   */
  const cancel = React.useCallback(async (choreId: string): Promise<boolean> => {
    const queue = queueRef.current
    if (!queue) return false
    const op = findOp(queue, choreId)
    if (!op || op.state !== 'pending' || op.attempts > 0) return false
    await queue.discard(op.id)
    return !queue.list().some((o) => o.id === op.id)
  }, [])

  /**
   * After the server undo succeeded: forget a queued tick that is not in
   * flight, so its replay (a stored receipt) does not mark it done again here.
   */
  const forget = React.useCallback(async (choreId: string): Promise<void> => {
    const queue = queueRef.current
    if (!queue) return
    const op = findOp(queue, choreId)
    if (!op || op.state === 'syncing') return
    await queue.discard(op.id).catch(() => {})
  }, [])

  return { savedIds, queueCompletion, cancel, forget }
}
