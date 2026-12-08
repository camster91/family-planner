import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { refusePairedDevice } from "@/lib/device-route";
import { featureGate } from "@/lib/feature-gate-server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { readD1RecipeGroceryReview } from "@/lib/cloudflare/recipe-grocery";
export const dynamic = "force-dynamic";

/** Read-only preparation. Default-list creation belongs exclusively to the add transaction. */
export async function GET(request: NextRequest) {
  try {
    const refusal = await refusePairedDevice(request);
    if (refusal) return refusal;
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    if (!["parent", "teen", "child"].includes(auth.user.role))
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    for (const key of ["meals", "lists"] as const) {
      const gate = await featureGate(auth.user.family_id, key);
      if (gate) return gate;
    }
    const familyId = auth.user.family_id;
    const recipeId = new URL(request.url).searchParams.get("recipeId");
    if (!recipeId)
      return NextResponse.json(
        { error: "recipeId is required" },
        { status: 400 },
      );
    const mealId = new URL(request.url).searchParams.get("mealId");
    const batchId = new URL(request.url).searchParams.get("batchId");
    const result = await readD1RecipeGroceryReview(
      {
        userId: auth.user.id,
        familyId,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      { recipeId, mealId, batchId },
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
    // Optional hints must not turn a disabled/failed comparison into a claim of absence.
  } catch (error) {
    logRouteError(
      "GET /api/lists/items/from-recipe/review",
      error,
      getRequestId(request),
    );
    return NextResponse.json(
      { error: "Could not load grocery review" },
      { status: 500 },
    );
  }
}
