import { getD1Database } from "@/lib/cloudflare/database";
import { deletePrivateObject } from "@/lib/cloudflare/storage";
import { familyNameHttp } from "@/lib/family-name-http";
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateRequest,
  authenticateWithFamily,
  requireParent,
} from "@/lib/api-auth";
import { createFamilySchema, deleteFamilySchema } from "@/lib/validations";
import { refusePairedDevice } from "@/lib/device-route";
import { readIdempotencyKey } from "@/lib/idempotency";
import {
  checkFreshAuthorization
} from "@/lib/account-deletion-http";
import {
  deletionError,
  nativeDeletionResponse,
} from "@/lib/account-deletion-http";
import {
  deleteD1Household,
  NativeAccountDeletionError,
  readD1DeletionOptions,
} from "@/lib/cloudflare/account-deletion";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { refuseSampleAccount } from "@/lib/sample-account";

export const dynamic = "force-dynamic";

// POST - Create a new family
export async function POST(request: NextRequest) {
  try {
    const [payload, error] = await authenticateRequest(request);
    if (error) return error;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = createFamilySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }

    const { createD1FamilyHttp } =
      await import("@/lib/cloudflare/family-create-http");
    return await createD1FamilyHttp(payload, parsed.data.name);

    // Check if user already has a family
    // Under the caller's user lock (docs/product/ACCOUNT_DELETION.md): an account
    // deletion holds it from before it reads family_id, so a household is never
    // created for an account that is being deleted (which would leave a Family
    // with no members). Re-checked here under the lock.
    // A unique collision on the new invite code aborts the transaction, so the
    // whole transaction is retried with a fresh code (INVITE_CODE_ATTEMPTS).
  } catch (error) {
    logRouteError("POST /api/family", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// GET - Get current user's family details
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const { getD1Database } = await import("@/lib/cloudflare/database");
    const { readD1Family } = await import("@/lib/cloudflare/membership");
    const result = await readD1Family(await getD1Database(), {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      generation: auth.payload.tv ?? 0,
    });
    return result
      ? NextResponse.json(result)
      : NextResponse.json({ error: "Family not found" }, { status: 404 });
  } catch (error) {
    logRouteError("GET /api/family", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// PATCH - Update family settings (parents only, must be in that family)
export async function PATCH(request: NextRequest) {
  return familyNameHttp(request);
}

// DELETE - Delete the whole household and every member account in it
// (docs/product/ACCOUNT_DELETION.md). Body: { familyId, password, confirmation }
// where `confirmation` is the household name typed out.
//
// Only the household's only parent may do this (another parent: 409
// OTHER_PARENTS_EXIST; each parent deletes their own account with
// DELETE /api/users and the last one deletes the household). Teens and
// children get 403. Fresh authorization every time: the current password and
// the typed household name. The deletion is an explicit ordered sequence
// (src/lib/account-deletion.ts `deleteHousehold`): sessions, shared devices,
// invitations and other tokens, calendar connections, uploaded files, stored
// idempotency records, then every household row and the member accounts.
// A paired shared device gets 403 before person auth. Optional
// Idempotency-Key: a duplicate while the first runs is 409; once it finished
// the caller no longer exists, so a retry is 401.
export async function DELETE(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const sample = refuseSampleAccount(auth.user.id);
    if (sample) return sample;

    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = deleteFamilySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "familyId is required" },
        { status: 400 },
      );
    }

    if (parsed.data.familyId !== auth.user.family_id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const idem = readIdempotencyKey(request);
    if (idem.error) return idem.error;

    const options = await readD1DeletionOptions(
      auth.user.id,
      await getD1Database(),
    );
    if (!options?.household || options.household.id !== auth.user.family_id)
      return NextResponse.json(
        { error: "Family not found" },
        { status: 404 },
      );
    const refused = await checkFreshAuthorization(
      auth.user.id,
      body,
      options.household.name,
    );
    if (refused) return refused;
    try {
      const result = await deleteD1Household(
        auth.user.family_id,
        auth.user.id,
        {
          database: await getD1Database(),
          idempotencyKey: idem.key,
          removeObject: deletePrivateObject,
        },
      );
      return nativeDeletionResponse(
        {
          userId: auth.user.id,
          familyId: auth.user.family_id,
          action: "household.delete",
        },
        {
          success: true,
          mode: result.mode,
          membersRemoved: result.membersRemoved,
          filesRemoved: result.filesRemoved,
          filesNotRemoved: result.filesNotRemoved,
        },
      );
    } catch (error) {
      if (error instanceof NativeAccountDeletionError)
        return deletionError(error.status, error.code, error.message);
      throw error;
    }
  } catch (error) {
    logRouteError("DELETE /api/family", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
