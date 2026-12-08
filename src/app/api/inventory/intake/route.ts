import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { refusePairedDevice } from "@/lib/device-route";
import {
  boundedRequestText,
  RequestBodyTooLarge,
} from "@/lib/bounded-request-text";
import {
  readIdempotencyKey,
  idempotencyError
} from "@/lib/idempotency";
import { inventoryIntakeInput } from "@/lib/inventory-intake-contract";
import { InventoryInputError } from "@/lib/inventory";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { refuseInventoryRecoveryOwner } from "@/lib/inventory-recovery-server";
import { intakeD1Inventory } from "@/lib/cloudflare/inventory";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { checkD1RateLimit } from "@/lib/cloudflare/rate-limit";
import { getD1Database } from "@/lib/cloudflare/database";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, code: string) =>
  NextResponse.json({ error: { code } }, { status, headers });
async function handle(request: NextRequest) {
  try {
    const device = await refusePairedDevice(request);
    if (device) return device;
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const ownerRefusal = refuseInventoryRecoveryOwner(
      request,
      auth.payload,
      auth.user,
    );
    if (ownerRefusal) return ownerRefusal;
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      tokenVersion: auth.payload.tv ?? 0,
    };
    if (request.method === "GET")
      return NextResponse.json(
        { userId: actor.userId, familyId: actor.familyId },
        { headers },
      );
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    if (!key) return idempotencyError("IDEMPOTENCY_KEY_REQUIRED");
    if (
      !(await checkD1RateLimit(
        await getD1Database(),
        `inventory-intake:${actor.userId}`,
        60,
        60_000,
        Date.now(),
      )).allowed
    )
      return fail(429, "RATE_LIMITED");
    let body: unknown;
    try {
      body = JSON.parse(await boundedRequestText(request, 8192));
    } catch (error) {
      return fail(error instanceof RequestBodyTooLarge ? 413 : 400, "INVALID_DRAFT");
    }
    const input = inventoryIntakeInput.safeParse(body);
    if (!input.success) return fail(400, "INVALID_DRAFT");
    try {
      const result = await intakeD1Inventory(
        {
          userId: actor.userId,
          familyId: actor.familyId,
          role: auth.user.role,
          generation: actor.tokenVersion,
        },
        input.data,
        key,
      );
      return NextResponse.json(result.body, {
        status: result.status,
        headers: {
          ...headers,
          ...(result.replayed ? { "Idempotency-Replayed": "true" } : {}),
        },
      });
    } catch (error) {
      if (error instanceof D1PersonReceiptError)
        return idempotencyError(error.code);
      throw error;
    }
  } catch (error) {
    if (error instanceof InventoryInputError)
      return fail(400, "INGREDIENT_UNAVAILABLE");
    logRouteError("inventory intake", error, getRequestId(request));
    return fail(500, "INTAKE_UNCONFIRMED");
  }
}
export async function GET(request: NextRequest) {
  const response = await handle(request);
  response.headers.set("Cache-Control", headers["Cache-Control"]);
  return response;
}
export const POST = GET;
