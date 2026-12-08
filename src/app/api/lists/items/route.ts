import { readD1ListItemsApi } from "@/lib/cloudflare/list-read";
import { NextRequest, NextResponse } from "next/server";
import { featureGate } from "@/lib/feature-gate-server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { DEPRECATED_SINCE_289, markDeprecated } from "@/lib/deprecation";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import {
  parseListItemPaging
} from "@/lib/list-item-paging";

export const dynamic = "force-dynamic";

// GET /api/lists/items?listId=<id>
// Returns the items of one list (family-scoped). The list index endpoint only
// includes counts, so this is the read side of the items CRUD.
//
// Deprecated (route inventory F-5, #289): no in-app caller (the list page
// reads on the server), only e2e/. Legacy no-limit responses stay unchanged until the ADR-0004 review
// of installed Android clients; every response adds a `Deprecation` header.
export async function GET(request: NextRequest) {
  return markDeprecated(await readListItems(request), {
    since: DEPRECATED_SINCE_289,
  });
}

async function readListItems(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    // O-11 (ADR-0007): lists are feature-gated server-side like every other domain.
    const gate = await featureGate(auth.user.family_id, "lists");
    if (gate) return gate;

    const listId = request.nextUrl.searchParams.get("listId");
    if (!listId) {
      return NextResponse.json(
        { error: "listId is required" },
        { status: 400 },
      );
    }

    const paging = parseListItemPaging(request.nextUrl.searchParams, {
      familyId: auth.user.family_id,
      listId,
    });
    if (
      !paging.ok ||
      (paging.paged &&
        request.nextUrl.searchParams.getAll("listId").length > 1)
    )
      return NextResponse.json(
        { error: paging.ok ? "Duplicate listId" : paging.error },
        { status: 400 },
      );
    const result = await readD1ListItemsApi(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload?.tv ?? 0,
      },
      listId,
      paging,
    );
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
    // Grocery/shopping lists (#273): every row carries its resolved store
    // `section`, and the response says whether and in which order to group.
  } catch (error) {
    logRouteError("GET /api/lists/items", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
