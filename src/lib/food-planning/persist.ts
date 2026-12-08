/** Canonical write composition. The person HTTP adapter always supplies the
 * concrete reviewed-source guard; that guard must bind the entire command,
 * renew all food/calendar evidence and enforce its original observation lease.
 * Do not return a failure from inside the transaction after the first effect. */
import type { Prisma } from "@prisma/client";
import {
  type EffectResult,
} from "../idempotency";
import { type FoodPlanActor } from "./server";

import {
  FOOD_APPLY_ACTION,
  reviewedFoodWrite,
  foodApplyReceipt,
  type ReviewedFoodWrite,
  type FoodApplyReceipt,
} from "./apply-contract";
export {
  FOOD_APPLY_ACTION,
  reviewedFoodWrite,
  foodApplyReceipt,
  type ReviewedFoodWrite,
  type FoodApplyReceipt,
} from "./apply-contract";
/** Required dependency, never optional/fallback. Verification runs in the same
 * transaction before any child write. assertCurrent checks only lease/rollout
 * at the last write boundary; own meal writes must not invalidate their source. */
export interface FoodWriteSourceGuard {
  verify(
    tx: Prisma.TransactionClient,
    actor: FoodPlanActor,
    input: ReviewedFoodWrite,
  ): Promise<void>;
  assertCurrent(): void;
}
export class FoodWriteRefused extends Error {
  constructor(readonly result: EffectResult) {
    super("Food plan save refused");
  }
}
