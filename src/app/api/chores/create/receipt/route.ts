import { readD1ChoreCreateReceipt } from "@/lib/cloudflare/chore-create";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily, requireParent } from "@/lib/api-auth";
import { isValidIdempotencyKey } from "@/lib/idempotency-key";
import { isProfileChoreEnabled } from "@/lib/profile-chore-gates";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";

export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

type ReceiptActor = { userId: string; familyId: string; tokenVersion: number };

/** Read-only proof for the original chore create. No cached title, assignment,
 * points, routine or other private content leaves this route. No replay/pruning.
 */
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    const refusal = error ?? (auth ? requireParent(auth.user.role) : null);
    if (refusal) {
      refusal.headers.set("Cache-Control", "private, no-store");
      return refusal;
    }
    if (!auth) return reply({ error: "Unauthorized" }, 401);
    const key = request.headers.get("Idempotency-Key")?.trim() ?? "";
    const hash = request.headers.get("X-Chore-Request-Hash") ?? "";
    const action = request.headers.get("X-Chore-Create-Action");
    if (
      !isValidIdempotencyKey(key) ||
      !/^[a-f0-9]{64}$/.test(hash) ||
      (action !== "chore.create" && action !== "chore.profile.create")
    )
      return reply({ error: "Invalid chore receipt headers" }, 400);
    if (action === "chore.profile.create" && !isProfileChoreEnabled())
      return reply({ error: "MEMBER_PROTOCOL_UNAVAILABLE" }, 409);
    const actor: ReceiptActor = { userId: auth.user.id, familyId: auth.user.family_id, tokenVersion: auth.payload.tv ?? 0 };
    const result = await readD1ChoreCreateReceipt({ userId: actor.userId, familyId: actor.familyId, generation: actor.tokenVersion }, key, hash, action);
    if (action === 'chore.profile.create' && !isProfileChoreEnabled()) return reply({ error: 'MEMBER_PROTOCOL_UNAVAILABLE' }, 409);
    return reply(result.body, result.status);
  } catch (error) {
    logRouteError("GET chore create receipt", error, getRequestId(request));
    return reply({ error: "Chore receipt unavailable" }, 500);
  }
}
