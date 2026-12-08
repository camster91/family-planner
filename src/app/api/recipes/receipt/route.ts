import {
  recipeExpectedReadOwnerRefusal,
  recipeReadOwnerHeaders,
} from "@/lib/recipe-read-authority";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { isValidIdempotencyKey } from "@/lib/idempotency-key";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { readD1RecipeReceipt } from "@/lib/cloudflare/recipe-library";

export const dynamic = "force-dynamic";
const reply = (
  body: unknown,
  status = 200,
  ownerHeaders: Record<string, string> = {},
) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...ownerHeaders },
  });

/** State-only canonical create receipt. No cached private recipe/title/source
 * is returned, and no receipt is created, refreshed, pruned or replayed.
 */
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    const actor = Object.freeze({
      userId: auth.user.id,
      familyId: auth.user.family_id,
      tokenVersion: auth.payload.tv ?? 0,
      originalRole: auth.user.role,
    });
    const original = {
      actorId: actor.userId,
      familyId: actor.familyId,
      role: actor.originalRole,
      generation: actor.tokenVersion,
    };
    const ownerRefusal = recipeExpectedReadOwnerRefusal(request, original);
    if (ownerRefusal) return ownerRefusal;
    const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
    const hash = request.headers.get("X-Recipe-Request-Hash") ?? "";
    if (!isValidIdempotencyKey(key) || !/^[a-f0-9]{64}$/.test(hash))
      return reply({ error: "Invalid recipe receipt headers" }, 400);
    const result = await readD1RecipeReceipt(
      {
        userId: actor.userId,
        familyId: actor.familyId,
        role: actor.originalRole,
        generation: actor.tokenVersion,
      },
      key,
      hash,
    );
    return reply(
      result.body,
      result.status,
      result.status === 200 ? recipeReadOwnerHeaders(original) : {},
    );
  } catch (error) {
    logRouteError("GET recipe receipt", error, getRequestId(request));
    return reply({ error: "Recipe receipt unavailable" }, 500);
  }
}
