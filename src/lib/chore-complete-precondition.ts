/**
 * Offline replay preconditions for completing a chore (#162,
 * docs/architecture/OFFLINE_SYNC.md "chore.complete"). Pure and runtime-free:
 * shared by the PostgreSQL helper (chore-complete.ts) and the D1 adapter.
 */
/**
 * What the person saw when they tapped (#162 offline replay). Checked under
 * the household lock, after the idempotency receipt: a retry of a tick that
 * already committed replays its stored answer and never reaches this check.
 */
export interface CompletionExpectation {
  /** The chore's `assigned_to` on the person's screen. */
  assignedTo: string
  /** The chore's `preparation_epoch` (advanced by every completion-state change). */
  completionEpoch: number
}

export type CompletionPreconditionCode = 'CHORE_REASSIGNED' | 'CHORE_CHANGED_SINCE_QUEUED'

/** A queued completion that no longer matches the chore; nothing was written. */
export class ChoreCompletionPreconditionFailed extends Error {
  readonly code: CompletionPreconditionCode
  constructor(code: CompletionPreconditionCode) {
    super(code)
    this.name = 'ChoreCompletionPreconditionFailed'
    this.code = code
  }
}

/** Client-facing refusal body for a failed precondition (409, final for the queue). */
export function completionPreconditionBody(code: CompletionPreconditionCode) {
  return {
    error: {
      code,
      message:
        code === 'CHORE_REASSIGNED'
          ? 'This chore was given to someone else, so it was not marked done.'
          : 'This chore changed after it was ticked, so it was not marked done. Check it and tap again.',
      retryable: false,
    },
  }
}

/**
 * Decide a queued completion against the chore's current row. `null` means
 * proceed; `'already'` means someone else's completion already satisfied it.
 */
export function evaluateCompletionExpectation(
  chore: { assigned_to: string | null; status: string; preparation_epoch: number },
  expected: CompletionExpectation
): CompletionPreconditionCode | 'already' | null {
  if (chore.assigned_to !== expected.assignedTo) return 'CHORE_REASSIGNED'
  if (chore.preparation_epoch === expected.completionEpoch) return null
  // The completion state moved since the tap. Done (by anyone) satisfies the
  // tick; open again means it was undone or sent back after: refuse.
  return chore.status === 'completed' || chore.status === 'verified' ? 'already' : 'CHORE_CHANGED_SINCE_QUEUED'
}
