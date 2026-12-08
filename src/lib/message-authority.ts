import type { EffectResult } from '@/lib/idempotency'

/** Upload compensation keeps the canonical refusal without logging media/owner details. */
export class MessageAuthorityRefusal extends Error {
  constructor(public readonly result: EffectResult) { super('Message authority changed'); this.name = 'MessageAuthorityRefusal' }
}
