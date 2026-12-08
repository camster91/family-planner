import { type RewardActionCommand } from "@/lib/reward-action-command";
import type { EffectResult } from "@/lib/idempotency";
export type RewardActor = {
  originalCommand?: RewardActionCommand;
  /** Original HTTP session generation; never renewed from a later DB value. */
  tokenVersion?: number;
  familyId: string;
  userId: string;
  role: string;
};

export type RewardMutation = {
  result: EffectResult;
  /** True only when this invocation performed the mutation. */
  applied: boolean;
  /** Actual price charged by a fresh claim, when applicable. */
  cost?: number;
  /** Atomic event/recipient handling already occurred; skip legacy fanout. */
  notificationHandled?: boolean;
};

export class InsufficientRewardXpError extends Error {}
