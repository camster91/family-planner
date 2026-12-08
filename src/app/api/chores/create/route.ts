import { handleD1ChoreCreation } from "@/lib/cloudflare/chore-create-http";
import { D1ChoreCreateReceiptError } from "@/lib/cloudflare/chore-create";
import {
  assistantSourceGuard,
  AssistantSourceRefused,
} from "@/lib/assistant-source-proof";
import { choreJson } from "@/lib/chore-json";
import { NextRequest } from "next/server";
import { authenticateWithFamily, requireParent } from "@/lib/api-auth";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { HouseholdMemberIdentityConflict } from "@/lib/household-member-lifecycle";
import {
  ProfileChoreError
} from "@/lib/chore-profile";
import {
  idempotencyError
} from "@/lib/idempotency";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    // A retry retains the page's original actor/household, even if another
    // tab changes accounts or moves the actor before the request arrives.
    const expectedActor = request.headers.get("X-Chore-Create-Actor");
    const expectedHousehold = request.headers.get("X-Chore-Create-Household");
    if ((expectedActor !== null || expectedHousehold !== null)
      && (expectedActor !== auth.user.id || expectedHousehold !== auth.user.family_id))
      return choreJson({ error: "This save belongs to a different session or household." }, { status: 409 });
    const sourceGuard = assistantSourceGuard(
      request,
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload?.tv ?? 0,
      },
      "chore_create",
    );

    // Only parents can create chores (mirrors the PATCH gate — kids shouldn't
    // be able to assign work or set their own point values)
    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return choreJson({ error: "Invalid JSON" }, { status: 400 });
    }
    return await handleD1ChoreCreation(request, auth, body, sourceGuard);
    // Profile assignment is an explicit, gated protocol-2 branch. Do not pass
    // it through the legacy schema: that would either reject a valid profile
    // target or, worse, infer an account from a member id.
    // Take turns (O-39): the first person in the order takes the first one,
    // whatever `assigned_to` says.
    // due_date is a date-only value: store the UTC calendar day at midnight.
    // Verify the assigned user belongs to the same family
    // Everyone taking turns must be in the caller's household (another
    // household's member reads the same as a missing one).
    // D3 (#102): a photo must be an upload owned by the caller's family.
  } catch (error) {
    if (error instanceof D1ChoreCreateReceiptError) return idempotencyError(error.code);
    if (error instanceof AssistantSourceRefused) return error.response();
    if (error instanceof ProfileChoreError) {
      const status =
        error.code === "PROFILE_TARGET_CONFLICT"
          ? 409
          : error.code === "PROFILE_TARGET_UNAVAILABLE"
            ? 404
            : 400;
      return choreJson({ error: error.code }, { status });
    }
    if (error instanceof HouseholdMemberIdentityConflict)
      return choreJson(
        { error: error.message, code: "IDENTITY_CONFLICT" },
        { status: 409 },
      );
    logRouteError("POST /api/chores/create", error, getRequestId(request));
    return choreJson({ error: "Internal server error" }, { status: 500 });
  }
}
