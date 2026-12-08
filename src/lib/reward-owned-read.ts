/** Original-owner current read, independent of any expired/uncertain write.
 * No automatic packet renewal or re-adoption of a changed source.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { rewardActionCommandsEnabled, rewardActionOwnerSchema } from "@/lib/reward-action-command";
import { REWARD_ACTION_OWNER_HEADER, sameRewardActionOwner } from "@/lib/reward-action-shared";
import { MEMBER_ID_PATTERN } from "@/lib/member-identity-schema";
import { readD1OwnedReward } from "@/lib/cloudflare/rewards";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, code: string) => NextResponse.json({ error: code, code }, { status, headers });
export async function readOwnedReward(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) { error.headers.set("Cache-Control", "private, no-store"); return error; }
    if (!rewardActionCommandsEnabled()) return fail(503, "REWARD_COMMAND_UNAVAILABLE");
    const raw = request.headers.get(REWARD_ACTION_OWNER_HEADER);
    let owner;
    try { owner = raw && raw.length <= 1024 ? rewardActionOwnerSchema.parse(JSON.parse(raw)) : null; }
    catch { return fail(400, "REWARD_COMMAND_INVALID"); }
    const currentOwner = { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 };
    if (!owner || !sameRewardActionOwner(currentOwner, owner)) return fail(409, "REWARD_COMMAND_OWNER_CHANGED");
    const params = new URL(request.url).searchParams;
    const id = params.get("rewardId");
    if (!id || !MEMBER_ID_PATTERN.test(id) || params.getAll("rewardId").length !== 1 || [...params.keys()].some(key => key !== "rewardId")) return fail(400, "REWARD_COMMAND_INVALID");
    const actor = { userId: owner.userId, familyId: owner.familyId, role: owner.role, tokenVersion: owner.generation };
    const result = await readD1OwnedReward({ userId: actor.userId, familyId: actor.familyId, role: actor.role, generation: actor.tokenVersion }, owner, id);
    return NextResponse.json(result.body, { status: result.status, headers });
  } catch { return fail(503, "REWARD_READ_UNAVAILABLE"); }
}
