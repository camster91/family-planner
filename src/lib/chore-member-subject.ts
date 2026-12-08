/** Compatibility for existing canonical chores; does not activate new profile-only writes. */
import type { Prisma } from "@prisma/client";
import { HouseholdMemberIdentityConflict } from "@/lib/household-member-lifecycle";
import { lockHousehold } from "@/lib/household-lock";

/** Legacy rows remain supported until explicit mappings exist; inactive owners never receive new work. */
export async function choreAssigneeForCreateInTx(
  tx: Prisma.TransactionClient,
  familyId: string,
  userId: string,
  options: { requireCanonical?: boolean; historical?: boolean } = {},
): Promise<{ assigned_to: string; assigned_member_id?: string }> {
  const assignee = await eligibleChoreAssigneeInTx(
    tx,
    familyId,
    userId,
    options,
  );
  if (!assignee) throw new HouseholdMemberIdentityConflict();
  return assignee;
}

type Assignee = { assigned_to: string; assigned_member_id?: string };
type Reference = { member_id: string; family_id: string };
type MemberState = { id: string; archived_at: Date | null; erasure_user_id: string | null };
function referenceMemberId(familyId: string, refs: readonly Reference[]): string | null {
  const ids = [...new Set(refs.map(ref => ref.member_id))];
  if (refs.some(ref => ref.family_id !== familyId) || ids.length > 1)
    throw new HouseholdMemberIdentityConflict();
  return ids[0] ?? null;
}
function projectAssignee(userId: string, accountPresent: boolean, memberId: string | null,
  member: MemberState | null, hasOtherAccount: boolean,
  options: { requireCanonical?: boolean; historical?: boolean } = {}): Assignee | null {
  if (!accountPresent) return null;
  if (!memberId) {
    if (options.requireCanonical) throw new HouseholdMemberIdentityConflict();
    return { assigned_to: userId };
  }
  if (!member || hasOtherAccount) throw new HouseholdMemberIdentityConflict();
  if (member.erasure_user_id || (member.archived_at && !options.historical)) return null;
  return { assigned_to: userId, assigned_member_id: memberId };
}

/** Source-owned eligibility reads; callers own locking or native atomic witnesses. */
export type ChoreAssigneeReadDb = {
  user: Pick<Prisma.TransactionClient["user"], "findFirst">;
  householdMemberLegacyMapping: Pick<Prisma.TransactionClient["householdMemberLegacyMapping"], "findMany" | "count">;
  householdMemberAccountLink: Pick<Prisma.TransactionClient["householdMemberAccountLink"], "findMany" | "count">;
  householdMember: Pick<Prisma.TransactionClient["householdMember"], "findFirst">;
};
/** For automatic series top-up only: an inactive participant is skipped, a contradictory identity is refused. */
export async function eligibleChoreAssigneeInTx(
  tx: Prisma.TransactionClient,
  familyId: string,
  userId: string,
  options: { requireCanonical?: boolean; historical?: boolean } = {},
): Promise<{ assigned_to: string; assigned_member_id?: string } | null> {
  await lockHousehold(tx, familyId);
  return eligibleChoreAssigneeFromReads(tx, familyId, userId, options);
}
export async function eligibleChoreAssigneeFromReads(
  tx: ChoreAssigneeReadDb, familyId: string, userId: string,
  options: { requireCanonical?: boolean; historical?: boolean } = {},
): Promise<{ assigned_to: string; assigned_member_id?: string } | null> {
  const [account, mappings, links] = await Promise.all([
    tx.user.findFirst({
      where: { id: userId, family_id: familyId },
      select: { id: true },
    }),
    tx.householdMemberLegacyMapping.findMany({
      where: { user_id: userId },
      select: { member_id: true, family_id: true },
    }),
    tx.householdMemberAccountLink.findMany({
      where: { user_id: userId },
      select: { member_id: true, family_id: true },
    }),
  ]);
  const id = referenceMemberId(familyId, [...mappings, ...links]);
  if (!account || !id) return projectAssignee(userId, !!account, id, null, false, options);
  const [member, otherMappings, otherLinks] = await Promise.all([
    tx.householdMember.findFirst({
      where: {
        id,
        family_id: familyId,
      },
      select: { id: true, archived_at: true, erasure_user_id: true },
    }),
    tx.householdMemberLegacyMapping.count({
      where: { member_id: id, user_id: { not: userId } },
    }),
    tx.householdMemberAccountLink.count({
      where: { member_id: id, user_id: { not: userId } },
    }),
  ]);
  return projectAssignee(userId, true, id, member, !!(otherMappings || otherLinks), options);
}

export type ChoreAssigneeEligibility =
  | { kind: "eligible"; assignee: Assignee }
  | { kind: "inactive" }
  | { kind: "conflict" };
