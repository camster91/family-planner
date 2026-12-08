import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  idempotencyError,
  readIdempotencyKey,
  type EffectResult,
} from "@/lib/idempotency";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import {
  createMealPrepSchema,
  mealPrepActionSchema,
  type CreateMealPrepInput,
  type MealPrepAction
} from "@/lib/meal-batches";
import { mutateD1MealPrep } from "@/lib/cloudflare/meal-bulk";
const errorMessages: Record<string, string> = {
  RECIPE_HISTORY_UNAVAILABLE:
    "The current recipe details could not be recorded. Your prep plan is kept. Review the linked recipes before marking it prepared.",
  BATCH_FULL:
    "Those portions are already planned or eaten. Reload the latest prep session.",
  STATE_CHANGED: "This plan changed elsewhere. Reload the latest prep session.",
  BEFORE_PREPARATION: "Meal dates must be on or after preparation.",
  PLANNER_FORBIDDEN: "Only parents and teens can manage prep sessions.",
  AUTH_CONTEXT_CHANGED:
    "The signed-in account or household changed. Reload before continuing.",
  PREP_NOT_READY: "Mark the session prepared before recording eaten portions.",
  NOT_ENOUGH_PORTIONS:
    "Not enough unplanned portions remain. Choose a planned meal or reload.",
};
export const batchFailure = (status: number, code: string): EffectResult => ({
  status,
  body: {
    error: {
      code,
      message:
        errorMessages[code] ??
        "This prep action is unavailable. Check your plan and try again.",
    },
  },
});
export function batchJson(result: EffectResult) {
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const BATCH_MEALS_SELECT = {
  id: true,
  batch_allocation_key: true,
  date: true,
  meal_type: true,
  servings: true,
} as const;
export const BATCH_CONSUMPTION_SELECT = {
  id: true,
  meal_id: true,
  servings: true,
  consumed_at: true,
} as const;

export async function mealPrepMutation(
  request: NextRequest,
  kind: "create" | "action",
) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    if (!["parent", "teen"].includes(auth.user.role))
      return batchJson(batchFailure(403, "PLANNER_FORBIDDEN"));
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    if (!key) return idempotencyError("IDEMPOTENCY_KEY_REQUIRED");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return batchJson(batchFailure(400, "INVALID_DRAFT"));
    }
    const parsed =
      kind === "create"
        ? createMealPrepSchema.safeParse(body)
        : mealPrepActionSchema.safeParse(body);
    if (!parsed.success) return batchJson(batchFailure(400, "INVALID_DRAFT"));
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      tokenVersion: auth.payload.tv ?? 0,
    };
    if (
      parsed.data.expected_family_id !== actor.familyId ||
      parsed.data.expected_user_id !== actor.userId
    )
      return batchJson(batchFailure(403, "AUTH_CONTEXT_CHANGED"));
    const result = await mutateD1MealPrep(
      { userId: actor.userId, familyId: actor.familyId, role: auth.user.role, generation: actor.tokenVersion },
      parsed.data as CreateMealPrepInput | MealPrepAction,
      key,
    );
    const response = batchJson(result);
    if (result.replayed) response.headers.set("Idempotency-Replayed", "true");
    return response;
  } catch (error) {
    logRouteError(`meal-prep.${kind}`, error, getRequestId(request));
    return batchJson(batchFailure(500, "SAVE_UNCONFIRMED"));
  }
}
