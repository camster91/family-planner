import { updateD1ListItem } from "@/lib/cloudflare/list-write";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { idempotencyError } from "@/lib/idempotency";
import { NextRequest, NextResponse } from "next/server";
import { featureGate } from "@/lib/feature-gate-server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { updateListItemSchema } from "@/lib/validations";
import { readIdempotencyKey } from "@/lib/idempotency";
import { apiError, logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { personQueueOwner, queueOwnerMatches } from "@/lib/queue-owner-server";
import { QUEUE_OWNER_HEADER } from "@/lib/queue-owner-contract";
import {
  canEditListItem,
  LIST_ITEM_CHILD_MESSAGE,
} from "@/lib/role-capabilities";

export const dynamic = "force-dynamic";

/** Fields a child may send: a tick or untick, nothing that changes the item. */
const TICK_FIELDS = new Set(["itemId", "checked", "expectedUpdatedAt"]);

/**
 * PATCH /api/lists/items/update
 *
 * Accepts an optional `Idempotency-Key` header (#162, API_CONTRACTS.md
 * "Idempotency"): the offline queue replays a tick/untick with the same key
 * and gets the stored result instead of a second write.
 *
 * Convergence (OFFLINE_SYNC.md "Conflict policy"): `checked` is an explicit
 * desired state, never a toggle, and the last write the server receives wins.
 * The compare-and-write is atomic (`updateD1ListItem`, src/lib/cloudflare/list-write.ts):
 * setting an item to the state it already has is a no-op, so a duplicate or a
 * second device making the same change keeps the original `checked_by` /
 * `checked_at` attribution.
 */
export async function PATCH(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    // O-11 (ADR-0007): lists are feature-gated server-side like every other domain.
    const gate = await featureGate(auth.user.family_id, "lists");
    if (gate) return gate;

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    if (
      (key || request.headers.has(QUEUE_OWNER_HEADER)) &&
      !queueOwnerMatches(request, personQueueOwner(request, auth.payload))
    ) {
      return apiError(
        409,
        "QUEUE_OWNER_CHANGED",
        "Saved changes need a current compatible session. Keep them and review recovery before retrying.",
        {
          requestId: getRequestId(request),
          shape: "nested",
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = updateListItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }
    // A child may tick but not change an item (name, quantity, amount...).
    // Checked before either backend so D1 and Postgres refuse alike.
    if (
      !canEditListItem(auth.user.role) &&
      Object.entries(parsed.data).some(
        ([field, value]) => value !== undefined && !TICK_FIELDS.has(field),
      )
    )
      return NextResponse.json(
        { error: LIST_ITEM_CHILD_MESSAGE, code: "LIST_ITEM_EDIT_FORBIDDEN" },
        { status: 403 },
      );

    const actor = {
      familyId: auth.user.family_id,
      addedBy: auth.user.id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    };
    const result = await updateD1ListItem(
      {
        userId: actor.addedBy,
        familyId: actor.familyId,
        role: actor.role,
        generation: actor.generation,
      },
      parsed.data,
      key,
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: result.replayed
        ? { "Idempotency-Replayed": "true" }
        : undefined,
    });
  } catch (error) {
    if (error instanceof D1PersonReceiptError)
      return idempotencyError(error.code);
    logRouteError(
      "PATCH /api/lists/items/update",
      error,
      getRequestId(request),
    );
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
