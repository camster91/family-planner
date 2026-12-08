import { NextRequest, NextResponse } from "next/server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { createPickupSchema } from "@/lib/validations";
import { authenticateWithFamily } from "@/lib/api-auth";
import { getD1Database } from "@/lib/cloudflare/database";
import { readD1Pickups, createD1Pickup } from "@/lib/cloudflare/pickups";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";

export async function GET(request: NextRequest) {
  const [auth, error] = await authenticateWithFamily(request);
  if (error) return error;
  const result = await readD1Pickups(
    {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    },
    await getD1Database(),
  );
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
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
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = createPickupSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }
    const result = await createD1Pickup(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      parsed.data,
      await getD1Database(),
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
    // Owner decision 2026-11-19: children read pickups only.
    // An assignee, if given, must be a member of the caller's family.
  } catch (error) {
    if (error instanceof D1PersonReceiptError)
      return NextResponse.json({ error: error.code }, { status: 409 });
    logRouteError("POST /api/pickups", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
