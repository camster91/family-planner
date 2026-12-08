import {
  foodGroceryOutcomeInput,
  foodGroceryUndoInput,
} from "./grocery-outcomes-contract";
import { foodOptionsQuery } from "./options-contract";
/** Strict person/owner-bound save and read-only receipt inspection. */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateWithFamily } from "../api-auth";
import { getD1Database } from "../cloudflare/database";
import {
  D1FoodPlanningUnavailable,
  applyD1FoodPlan,
} from "../cloudflare/food-planning";
import {
  readD1FoodGroceryOutcomes,
  readD1FoodOptions,
  readD1FoodRecoveryContext,
  inspectD1FoodRequest,
  undoD1FoodGroceryAdd,
  D1FoodGroceryUnavailable,
} from "../cloudflare/food-recovery";
import { D1PersonReceiptError } from "../cloudflare/person-effect";
import {
  boundedRequestText,
  RequestBodyTooLarge,
} from "../bounded-request-text";
import { checkRateLimit } from "../rate-limit-db";
import {
  idempotencyError,
  readIdempotencyKey,
  type EffectResult,
} from "../idempotency";
import {
  reviewedFoodWrite,
  foodApplyReceipt,
  foodApplyReceiptMatches
} from "./apply-contract";
import {
  FoodWriteRefused,
} from "./persist";
import { FoodReviewRefused } from "./review-proof";
import { FoodPlanningUnavailable, type FoodPlanActor } from "./server";
import { foodRequestOwner } from "./owner";
import {
  FoodSourceVersionsUnavailable,
} from "./source-versions";
import {
  FOOD_OWNER_HEADER,
  FOOD_BODY_MAX_BYTES,
  foodRecoveryInput,
  foodRecoveryKey,
} from "./recovery-contract";
const headers = { "Cache-Control": "private, no-store" };
const failure = (status: number, code: string): EffectResult => ({
  status,
  body: { error: { code } },
});
function knownFailure(error: unknown): EffectResult | null {
  if (error instanceof FoodWriteRefused) return error.result;
  if (error instanceof FoodSourceVersionsUnavailable)
    return failure(409, "UNAVAILABLE");
  if (error instanceof FoodReviewRefused) return failure(409, error.code);
  if (error instanceof FoodPlanningUnavailable)
    return failure(error.code === "FORBIDDEN" ? 403 : 409, error.code);
  if (error instanceof D1PersonReceiptError) return failure(409, error.code);
  if (error instanceof D1FoodPlanningUnavailable)
    return failure(error.code === "FORBIDDEN" ? 403 : 409, error.code);
  if (error instanceof D1FoodGroceryUnavailable)
    return failure(409, error.code);
  if (error instanceof RequestBodyTooLarge)
    return failure(413, "INVALID_REQUEST");
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return failure(400, "INVALID_REQUEST");
  return null;
}
const json = (result: EffectResult) =>
  NextResponse.json(result.body, { status: result.status, headers });

export async function handleFoodHttp(
  request: NextRequest,
  mode:
    "context" | "apply" | "inspect" | "options" | "outcomes" | "undo-grocery",
) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    const actor: FoodPlanActor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    };
    const db = await getD1Database();
    const owner = foodRequestOwner(request, auth.payload, actor);
    if (
      !(
        await checkRateLimit(
          `food-${mode}:${actor.userId}`,
          mode === "context"
            ? 120
            : mode === "inspect" || mode === "options" || mode === "outcomes"
              ? 60
              : 20,
          60000,
        )
      ).allowed
    )
      return json(failure(429, "RATE_LIMITED"));
    if (mode === "context")
      return NextResponse.json(
        await readD1FoodRecoveryContext(db, actor, owner),
        { headers },
      );
    if (!owner || request.headers.get(FOOD_OWNER_HEADER) !== owner.scope)
      return json(failure(403, "AUTH_CONTEXT_CHANGED"));
    if (mode === "outcomes" || mode === "undo-grocery") {
      const raw: unknown = JSON.parse(
        await boundedRequestText(request, 196608),
      );
      const result =
        mode === "outcomes"
          ? await (() => {
              const input = foodGroceryOutcomeInput.parse(raw);
              return readD1FoodGroceryOutcomes(
                db,
                actor,
                input.entry,
                owner.scope,
              );
            })()
          : await (() => {
              const input = foodGroceryUndoInput.parse(raw);
              return undoD1FoodGroceryAdd(
                db,
                actor,
                input.entry,
                input.requestId,
                owner.scope,
              );
            })();
      if (Buffer.byteLength(JSON.stringify(result), "utf8") > 131072)
        return json(failure(409, "UNAVAILABLE"));
      return NextResponse.json(result, { headers });
    }
    if (mode === "options") {
      const query = foodOptionsQuery.parse(
        JSON.parse(await boundedRequestText(request, 16384)),
      );
      const result = await readD1FoodOptions(db, actor, query);
      if (Buffer.byteLength(JSON.stringify(result), "utf8") > 131072)
        return json(failure(409, "UNAVAILABLE"));
      return NextResponse.json(result, { headers });
    }
    if (mode === "inspect") {
      const input = foodRecoveryInput.parse(
        JSON.parse(await boundedRequestText(request, 196608)),
      );
      const result = await inspectD1FoodRequest(
        db,
        actor,
        input.entry,
        owner.scope,
      );
      if (Buffer.byteLength(JSON.stringify(result), "utf8") > 262144)
        return json(failure(409, "UNAVAILABLE"));
      return NextResponse.json(result, { headers });
    }
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) {
      keyError.headers.set("Cache-Control", "private, no-store");
      return keyError;
    }
    if (!key) {
      const response = idempotencyError("IDEMPOTENCY_KEY_REQUIRED");
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    if (!foodRecoveryKey.safeParse(key).success)
      return json(failure(400, "INVALID_REQUEST"));
    const command = reviewedFoodWrite.parse(
      JSON.parse(await boundedRequestText(request, FOOD_BODY_MAX_BYTES)),
    );
    const result = await applyD1FoodPlan(
      await getD1Database(),
      actor,
      command,
      key,
    );
    if (
      result.status === 201 &&
      (!foodApplyReceipt.safeParse(result.body).success ||
        !foodApplyReceiptMatches(result.body, command))
    )
      return json(failure(409, "RECEIPT_UNAVAILABLE"));
    return json({ status: result.status, body: result.body });
    // Do not reserve keys, read receipts or return private pointers first.
    // Do not gate completed receipt replay on readiness, source lease or targets.
  } catch (error) {
    // A transport/transaction failure does not establish that no effect committed.
    return json(
      knownFailure(error) ??
        failure(
          mode === "apply" ? 500 : 409,
          mode === "apply" ? "SAVE_UNCONFIRMED" : "UNAVAILABLE",
        ),
    );
  }
}
