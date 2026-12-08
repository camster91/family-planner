import { NextRequest } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { getRequestId } from "@/lib/request-id";
import { logRouteError } from "@/lib/api-error";
import {
  batchFailure,
  batchJson,
  mealPrepMutation
} from "@/lib/meal-batch-api";
import { readD1MealPrep } from "@/lib/cloudflare/meal-bulk";

export const dynamic = "force-dynamic";
export const POST = (request: NextRequest) =>
  mealPrepMutation(request, "create");

export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    const cursor = new URL(request.url).searchParams.get("cursor");
    const sessionId = new URL(request.url).searchParams.get("sessionId");
    if (cursor !== null && (cursor.length === 0 || cursor.length > 128))
      return batchJson(batchFailure(400, "INVALID_CURSOR"));
    if (
      sessionId !== null &&
      (cursor !== null || sessionId.length === 0 || sessionId.length > 128)
    )
      return batchJson(batchFailure(400, "INVALID_CURSOR"));
    const result = await readD1MealPrep(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      { cursor, sessionId },
    );
    return batchJson(result);
  } catch (error) {
    logRouteError("GET /api/meals/bulk", error, getRequestId(request));
    return batchJson(batchFailure(500, "LOAD_FAILED"));
  }
}
