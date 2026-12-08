import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  inventoryRecoveryEnabled,
  inventoryRecoveryOwner,
} from "@/lib/inventory-recovery-server";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { checkD1RateLimit } from "@/lib/cloudflare/rate-limit";
import { getD1Database } from "@/lib/cloudflare/database";
import { readD1InventoryRecoveryContext } from "@/lib/cloudflare/inventory-recovery";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
export async function GET(request: NextRequest) {
  try {
    // Refuses paired-device context before person cookies. No shared journal.
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", headers["Cache-Control"]);
      return error;
    }
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    };
    const database = await getD1Database();
    if (!(await checkD1RateLimit(database, `inventory-recovery:${actor.userId}`, 240, 60_000, Date.now())).allowed)
      return NextResponse.json({ error: { code: "RATE_LIMITED" } }, { status: 429, headers });
    const owner = inventoryRecoveryOwner(request, auth.payload, auth.user);
    const result = await readD1InventoryRecoveryContext(actor, {
      enabled: inventoryRecoveryEnabled() && owner !== null,
      owner,
    }, database);
    return NextResponse.json(result.body, { status: result.status, headers });
  } catch (error) {
    logRouteError("inventory recovery", error, getRequestId(request));
    return NextResponse.json(
      { error: { code: "INVENTORY_RECOVERY_UNAVAILABLE" } },
      { status: 500, headers },
    );
  }
}
