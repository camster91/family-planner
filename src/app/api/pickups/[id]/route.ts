import { NextRequest, NextResponse } from "next/server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { authenticateWithFamily } from "@/lib/api-auth";
import { getD1Database } from "@/lib/cloudflare/database";
import { deleteD1Pickup, updateD1Pickup } from "@/lib/cloudflare/pickups";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const [auth, error] = await authenticateWithFamily(
      request as NextRequest,
    );
    if (error) return error;
    // Owner decision 2026-11-19: children read pickups only. Checked here,
    // before any write, so a direct API call cannot bypass the page.
    if (auth.user.role === "child")
      return NextResponse.json(
        { error: "Children can view pickups only" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    const { id } = await params;
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400 },
      );
    const completed =
      "completed" in raw && typeof raw.completed === "boolean"
        ? raw.completed
        : undefined;
    const result = await updateD1Pickup(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      completed,
      await getD1Database(),
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
    // Owner decision 2026-11-19: children read pickups only.
  } catch (err) {
    if (err instanceof D1PersonReceiptError)
      return NextResponse.json({ error: err.code }, { status: 409 });
    logRouteError("PATCH /api/pickups/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const [auth, error] = await authenticateWithFamily(
      request as NextRequest,
    );
    if (error) return error;
    const { id } = await params;
    const result = await deleteD1Pickup(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      await getD1Database(),
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
    // D9 (#102): any member may create or complete a pickup; deleting one is
    // parent-only.
  } catch (err) {
    if (err instanceof D1PersonReceiptError)
      return NextResponse.json({ error: err.code }, { status: 409 });
    logRouteError("DELETE /api/pickups/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
