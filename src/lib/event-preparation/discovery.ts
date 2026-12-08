import { memberIdentityIdSchema } from "@/lib/member-subject-contract";
import { eventPreparationReady } from "./owner";
export type PreparationBacklinks = Record<string, string>;
export async function readPreparationBacklinks(
  input: { userId: string; familyId: string; role: string; tokenVersion?: number; choreIds: string[] },
): Promise<PreparationBacklinks> {
  if (!eventPreparationReady() || input.role !== "parent") return {};
  // This is an entry-point projection, not an exhaustive preparation summary.
  // Limit total work even when the chore board contains a larger history.
  const ids = [...new Set(input.choreIds)]
    .filter((id) => memberIdentityIdSchema.safeParse(id).success)
    .slice(0, 300);
  const { d1EventPreparationStorageAvailable } = await import("@/lib/cloudflare/chore-read-policy");
  if (!(await d1EventPreparationStorageAvailable())) return {};
  const { readD1ParentPreparationContext } = await import("@/lib/cloudflare/preparation-context");
  return (await readD1ParentPreparationContext({ ...input, choreIds: ids })).backlinks;
}

/** Account-person child/teen projection: own canonical tasks only. No profile
 * impersonation, other people's checks, plan source tokens or edit capability.
 * Event titles are the existing shared-schedule field, never private details. */
export type OwnPreparationContext = Record<string, { eventTitle: string }>;
export async function readOwnPreparationContext(
  input: { userId: string; familyId: string; role: string; choreIds: string[] },
): Promise<OwnPreparationContext> {
  if (!eventPreparationReady() || !["child", "teen"].includes(input.role))
    return {};
  const ids = [...new Set(input.choreIds)]
    .filter((id) => memberIdentityIdSchema.safeParse(id).success)
    .slice(0, 150);
  const { readD1OwnPreparationContext } = await import("@/lib/cloudflare/chore-read-policy");
  return readD1OwnPreparationContext({ ...input, choreIds: ids });
}
