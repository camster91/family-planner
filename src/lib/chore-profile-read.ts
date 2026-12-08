export const CHORE_PROFILE_READ_BATCH = 200;
export type HydratedProfileMember = {
  id: string
  family_id: string
  name: string
  role: string
  age: number | null
  archived_at: Date | null
  erasure_user_id: string | null
  legacy_mapping: { user_id: string } | null
  account_link: { user_id: string } | null
}

export type ProfileHydrated<T> = T & { assigneeMember?: HydratedProfileMember | null }

/** Only requested own-household profiles, bounded independently of the board cap.
 * Archived profiles are retained for history; current action checks stay downstream.
 */
export async function hydrateChoreProfileMembers<T extends { assigned_member_id?: string | null }>(
  familyId: string,
  rows: readonly T[],
): Promise<ProfileHydrated<T>[]> {
  const { hydrateD1ChoreProfileMembers } = await import("@/lib/cloudflare/chore-read-policy");
  return hydrateD1ChoreProfileMembers(familyId, rows);
}
