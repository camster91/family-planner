import { NextRequest } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  batchFailure,
  batchJson,
} from "@/lib/meal-batch-api";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { readD1BatchRecipeHistory } from "@/lib/cloudflare/meal-bulk";
export const dynamic = "force-dynamic";
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    const { id } = await context.params;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id))
      return batchJson(batchFailure(404, "BATCH_UNAVAILABLE"));
    const result = await readD1BatchRecipeHistory(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 },
      id,
    );
    return batchJson(result);
  } catch (error) {
    logRouteError("GET prep recipe history", error, getRequestId(request));
    return batchJson(batchFailure(500, "LOAD_FAILED"));
  }
}
