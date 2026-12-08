import { type RoutineSubjectUnlinkPreparation } from '@/lib/routine-subject-unlink-read'
type Held = Extract<RoutineSubjectUnlinkPreparation, { kind: 'held' }>
export type RoutineSubjectUnlinkWriteResult = Held |
  { kind: 'held'; reason: 'stack-storage-unavailable' | 'stack-inventory-changed' | 'stack-budget' | 'stack-definition-held' | 'stack-version-exhausted' } |
  { kind: 'applied'; inspectedRoots: number; unchangedRoots: number; rewrittenRoots: number; invalidatedStacks: number }

/** After any SQL mutation, propagate this error out of the enclosing transaction. */
export class RoutineSubjectUnlinkWriteConflict extends Error {
  constructor() { super('Routine unlink preparation changed; roll back the transaction'); this.name = 'RoutineSubjectUnlinkWriteConflict' }
}
