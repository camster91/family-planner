import {
  recipeExpectedReadOwnerRefusal,
  recipeReadOwnerHeaders
} from "@/lib/recipe-read-authority";
import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body";
import { RECIPE_WRITE_MAX_BYTES } from "@/lib/recipe-input-contract";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { featureGate } from "@/lib/feature-gate-server";
import {
  RecipeInputError,
  canDeleteRecipe,
  canEditRecipe,
  updateRecipeSchema,
} from "@/lib/recipes";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import {
  RECIPE_OWNER_PROTOCOL,
  sameRecipeOwner,
} from "@/lib/recipe-owner-contract";
import {
  readD1Recipe,
  updateD1Recipe,
  deleteD1Recipe,
} from "@/lib/cloudflare/recipe-library";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { idempotencyError } from "@/lib/idempotency";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

// A recipe outside the caller's household is indistinguishable from a missing
// one: every lookup is scoped by family_id and answers the same 404.

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    (error as { code?: unknown }).code === "P2002",
  );
}

// GET /api/recipes/[id] — any role (O-7).
export async function GET(request: NextRequest, context: Context) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const original = Object.freeze({
      actorId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    });
    const ownerRefusal = recipeExpectedReadOwnerRefusal(request, original);
    if (ownerRefusal) return ownerRefusal;

    const gate = await featureGate(auth.user.family_id, "meals");
    if (gate) return gate;

    const { id } = await context.params;
    const native = await readD1Recipe(
      {
        userId: original.actorId,
        familyId: original.familyId,
        role: original.role,
        generation: original.generation,
      },
      id,
    );
    return NextResponse.json(native.body, {
      status: native.status,
      headers:
        native.status === 200
          ? recipeReadOwnerHeaders(original)
          : { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    logRouteError("GET /api/recipes/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// PATCH /api/recipes/[id] — parent or teen (O-7). `ingredients`, when given,
// replaces the whole ingredient set.
export async function PATCH(request: NextRequest, context: Context) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const original = Object.freeze({
      actorId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    });
    const ownerRefusal = recipeExpectedReadOwnerRefusal(request, original);
    if (ownerRefusal) return ownerRefusal;

    const gate = await featureGate(auth.user.family_id, "meals");
    if (gate) return gate;

    if (!canEditRecipe(auth.user.role)) {
      return NextResponse.json(
        { error: "Ask a parent or teen to change this recipe." },
        { status: 403 },
      );
    }

    let body: unknown;
    try {
      body = await readBoundedJson(request, RECIPE_WRITE_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError)
        return NextResponse.json(
          { error: { code: "RECIPE_REQUEST_TOO_LARGE" } },
          { status: 413, headers: { "Cache-Control": "private, no-store" } },
        );
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = updateRecipeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }
    const {
      ingredients,
      base_revision,
      base_updated_at,
      edit_protocol: _editProtocol,
      edit_owner,
      ...fields
    } = parsed.data;
    void _editProtocol; // Validated command metadata is never a Recipe column.
    if (
      edit_owner &&
      !sameRecipeOwner(edit_owner, {
        protocol: RECIPE_OWNER_PROTOCOL,
        ...original,
      })
    )
      return NextResponse.json(
        { error: { code: "RECIPE_OWNER_CHANGED" } },
        {
          status: 409,
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    const familyId = auth.user.family_id;
    const { id } = await context.params;

    const result = await updateD1Recipe(
      {
        userId: auth.user.id,
        familyId,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
      parsed.data,
    );
    if (result.status !== 200)
      return NextResponse.json(result.body, {
        status: result.status,
        headers: { "Cache-Control": "private, no-store" },
      });
    const detail = await readD1Recipe(
      {
        userId: auth.user.id,
        familyId,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
    );
    return NextResponse.json(detail.body, {
      status: detail.status,
      headers:
        detail.status === 200
          ? recipeReadOwnerHeaders(original)
          : { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    if (err instanceof RecipeInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (isUniqueViolation(err)) {
      return NextResponse.json(
        { error: "The recipe changed at the same time. Please try again." },
        { status: 409 },
      );
    }
    logRouteError("PATCH /api/recipes/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// DELETE /api/recipes/[id] — parent only (O-7). Linked meals and grocery items
// keep their rows (FK ON DELETE SET NULL; the meal keeps its recipe_name
// snapshot). A recipe still referenced by a frozen legacy MealPlanEntry is
// refused: that FK cascades, and legacy rows are never modified (ADR-0007).
export async function DELETE(request: NextRequest, context: Context) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "meals");
    if (gate) return gate;

    if (!canDeleteRecipe(auth.user.role)) {
      return NextResponse.json(
        { error: "Only parents can delete a recipe." },
        { status: 403 },
      );
    }

    const { id } = await context.params;
    const result = await deleteD1Recipe(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      id,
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
    logRouteError("DELETE /api/recipes/[id]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
