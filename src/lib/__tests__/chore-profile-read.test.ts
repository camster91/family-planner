/** Source authored only: canonical hydration never grants action authority. */
import { hydrateChoreProfileMembers, CHORE_PROFILE_READ_BATCH } from "../chore-profile-read";
const member = (id: string) => ({ id, family_id: "family-a", name: "Fixture", role: "child", age: 3,
  archived_at: null as Date | null, erasure_user_id: null, legacy_mapping: null, account_link: null });
it.each([
  [{ ...member("member-a"), family_id: "family-b" }],
  [member("unrequested")],
  [member("member-a"), member("member-a")],
].map(rows => [rows] as const))("refuses unexpected household/ID/duplicate results", async rows => {
  const findMany = jest.fn(async () => rows);
  await expect(hydrateChoreProfileMembers("family-a", [{ assigned_member_id: "member-a" }])).rejects.toThrow();
});
