import { refuseNoteRecoveryOwner } from "@/lib/note-create-recovery-server";
import {
  assistantSourceGuard,
  AssistantSourceRefused,
} from "@/lib/assistant-source-proof";
import { readIdempotencyKey } from "@/lib/idempotency";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { featureGate } from "@/lib/feature-gate-server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { createNoteSchema } from "@/lib/validations";
import { refusePairedDevice } from "@/lib/device-route";
import { createD1Note, readD1Notes } from "@/lib/cloudflare/notes-projects";

import { parseNotePaging } from "@/lib/note-paging";

export const dynamic = "force-dynamic";
// GET - List all pinned notes for the user's family
export async function GET(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "notes");
    if (gate) return gate;

    const paging = parseNotePaging(request.nextUrl.searchParams, auth.user.family_id);
    if (!paging.ok) return NextResponse.json(
      { error: paging.error, code: "NOTES_INVALID_PAGE" }, { status: 400 },
    );
    const result = await readD1Notes({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 }, paging);
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    logRouteError("GET /api/notes", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// POST - Create a new note
export async function POST(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "notes");
    if (gate) return gate;

    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = createNoteSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }
    if (parsed.data.expected_user_id !== undefined &&
      (parsed.data.expected_user_id !== auth.user.id || parsed.data.expected_family_id !== auth.user.family_id))
      return NextResponse.json({ error: { code: "NOTE_OWNER_CHANGED", retryable: false } }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    const ownerRefusal = refuseNoteRecoveryOwner(request, auth.payload, auth.user, true);
    if (ownerRefusal) return ownerRefusal;
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    };
    const sourceGuard = assistantSourceGuard(request, actor, "note_create");
    const result = await createD1Note(actor, parsed.data, key, sourceGuard);
    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { "Idempotency-Replayed": "true", "Cache-Control": "private, no-store" } : { "Cache-Control": "private, no-store" } });
  } catch (err) {
    if (err instanceof AssistantSourceRefused) return err.response();
    logRouteError("POST /api/notes", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
