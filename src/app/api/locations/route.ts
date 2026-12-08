import { NextRequest, NextResponse } from "next/server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { createLocationSchema } from "@/lib/validations";
import { authenticateWithFamily } from "@/lib/api-auth";
import { getD1Database } from "@/lib/cloudflare/database";
import { createD1Location, readD1Locations } from "@/lib/cloudflare/locations";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { idempotencyError } from "@/lib/idempotency";
import {
  readIdempotencyKey
} from "@/lib/idempotency";
import {
  locationJson,
  withLocationNoStore,
} from "./response";

export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const result = await readD1Locations(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      await getD1Database(),
    );
    return withLocationNoStore(
      NextResponse.json(result.body, { status: result.status }),
    );
    // Saved places carry precise addresses, which are parent-only (#102,
    // AUTHORIZATION.md). The kid dashboard has no locations surface.
  } catch (error) {
    logRouteError("GET /api/locations", error, getRequestId(request));
    return locationJson({ error: "Internal server error" }, 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return locationJson({ error: "Invalid JSON" }, 400);
    }
    const parsed = createLocationSchema.safeParse(json);
    if (!parsed.success)
      return locationJson({ error: parsed.error.issues[0].message }, 400);
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return withLocationNoStore(keyError);
    if (!key)
      return withLocationNoStore(
        idempotencyError("IDEMPOTENCY_KEY_REQUIRED"),
      );
    const result = await createD1Location(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      parsed.data,
      key,
      await getD1Database(),
    );
    const response = locationJson(result.body, result.status);
    if (result.replayed) response.headers.set("Idempotency-Replayed", "true");
    return response;
    // Run live parent and feature checks before idempotency can replay a
    // stored private response. The transaction below repeats both checks
    // after taking the canonical membership locks for the first attempt.
  } catch (error) {
    if (error instanceof D1PersonReceiptError)
      return idempotencyError(error.code);
    logRouteError("POST /api/locations", error, getRequestId(request));
    return locationJson({ error: "Internal server error" }, 500);
  }
}
