import { NextRequest, NextResponse } from "next/server";
import {
  authenticateWithFamily,
  requireParent,
} from "@/lib/api-auth";
import { refusePairedDevice } from "@/lib/device-route";
import { featureGate } from "@/lib/feature-gate-server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { updateHandoffSchema } from "@/lib/validations";
import { getD1Database } from "@/lib/cloudflare/database";
import { deleteD1Handoff, updateD1Handoff } from "@/lib/cloudflare/handoffs";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { idempotencyError, readIdempotencyKey } from "@/lib/idempotency";

export const dynamic = "force-dynamic";

// PATCH /api/handoff/[id] - Update a handoff (parent only, family-scoped)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "handoff");
    if (gate) return gate;

    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    const { id } = await params;

    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = updateHandoffSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }

    // The D1 repository owns the source/receipt guard and family-scoped
    // update. Keep the legacy Prisma path below unchanged.
    const parseDate = (v: unknown): Date | null => {
      if (!v || typeof v !== "string") return null;
      const d = new Date(v);
      return isNaN(d.getTime()) ? null : d;
    };
    if (
      parsed.data.arrival_time !== undefined &&
      parsed.data.arrival_time !== null &&
      (typeof parsed.data.arrival_time !== "string" ||
        !parseDate(parsed.data.arrival_time))
    ) {
      return NextResponse.json(
        { error: "Invalid arrival_time format" },
        { status: 400 },
      );
    }
    if (
      parsed.data.departure_time !== undefined &&
      parsed.data.departure_time !== null &&
      (typeof parsed.data.departure_time !== "string" ||
        !parseDate(parsed.data.departure_time))
    ) {
      return NextResponse.json(
        { error: "Invalid departure_time format" },
        { status: 400 },
      );
    }
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    const result = await updateD1Handoff(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      parsed.data,
      key,
      await getD1Database(),
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: {
        "Cache-Control": "private, no-store",
        ...(result.replayed ? { "Idempotency-Replayed": "true" } : {}),
      },
    });
    // Same datetime validation as POST — see POST handler for the rationale.
  } catch (err) {
    if (err instanceof D1PersonReceiptError) return idempotencyError(err.code);
    logRouteError("PATCH /api/handoff/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// DELETE /api/handoff/[id] - Delete a handoff (parent only, family-scoped)
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "handoff");
    if (gate) return gate;

    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    const { id } = await params;

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    const result = await deleteD1Handoff(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      key,
      await getD1Database(),
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: {
        "Cache-Control": "private, no-store",
        ...(result.replayed ? { "Idempotency-Replayed": "true" } : {}),
      },
    });
  } catch (err) {
    if (err instanceof D1PersonReceiptError) return idempotencyError(err.code);
    logRouteError("DELETE /api/handoff/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
