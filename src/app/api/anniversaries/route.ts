import { NextRequest, NextResponse } from "next/server";
import { readD1Anniversaries, createD1Anniversary } from "@/lib/cloudflare/anniversaries";
import { authenticateWithFamily } from "@/lib/api-auth";
import { featureGate } from "@/lib/feature-gate-server";
import { refusePairedDevice } from "@/lib/device-route";
import { idempotencyError, readIdempotencyKey } from "@/lib/idempotency";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { createAnniversarySchema } from "@/lib/validations";

export const dynamic = "force-dynamic";
// GET - List all anniversaries for the user's family, sorted by upcoming date
export async function GET(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "anniversaries");
    if (gate) return gate;

    const result = await readD1Anniversaries({
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    });
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
    // Dates are stored as UTC midnight. Count whole calendar days from the
    // server's UTC day (O-31), so a date falling today is 0 days away rather
    // than rolling to next year. The client recounts from its local day.
  } catch (err) {
    logRouteError("GET /api/anniversaries", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// POST - Create an anniversary
export async function POST(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "anniversaries");
    if (gate) return gate;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = createAnniversarySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }
    const { person_id } = parsed.data;

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    const result = await createD1Anniversary({
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    }, parsed.data, key);
    const response = NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
    if (result.replayed) response.headers.set("Idempotency-Replayed", "true");
    return response;

    // A linked person must be a member of the caller's family (#102).
  } catch (err) {
    if (err instanceof D1PersonReceiptError) return idempotencyError(err.code);
    logRouteError("POST /api/anniversaries", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
