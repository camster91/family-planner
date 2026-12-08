import { NextRequest } from "next/server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { createLocationSchema } from "@/lib/validations";
import { authenticateWithFamily } from "@/lib/api-auth";
import { getD1Database } from "@/lib/cloudflare/database";
import { deleteD1Location, updateD1Location } from "@/lib/cloudflare/locations";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { idempotencyError } from "@/lib/idempotency";
import {
  locationJson
} from "../response";

/** Parent-only, family-scoped full replacement for an existing private place. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const { id } = await params;
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return locationJson({ error: "Invalid JSON" }, 400);
    }
    const parsed = createLocationSchema.safeParse(json);
    if (!parsed.success)
      return locationJson({ error: parsed.error.issues[0].message }, 400);
    const result = await updateD1Location(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      parsed.data,
      await getD1Database(),
    );
    return locationJson(result.body, result.status);
  } catch (error) {
    if (error instanceof D1PersonReceiptError)
      return idempotencyError(error.code);
    logRouteError("PATCH /api/locations/[id]", error, getRequestId(request));
    return locationJson({ error: "Internal server error" }, 500);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const { id } = await params;
    const result = await deleteD1Location(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      await getD1Database(),
    );
    return locationJson(result.body, result.status);
  } catch (error) {
    if (error instanceof D1PersonReceiptError)
      return idempotencyError(error.code);
    logRouteError("DELETE /api/locations/[id]", error, getRequestId(request));
    return locationJson({ error: "Internal server error" }, 500);
  }
}
