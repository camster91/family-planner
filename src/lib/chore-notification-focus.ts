import { MEMBER_ID_PATTERN } from "@/lib/member-identity-schema";
export type ChoreNotificationFocus = {
  id: string; title: string; description: string | null; dueDate: string; canComplete: boolean;
  status: "pending" | "in_progress" | "completed" | "verified" | "approved" | "overdue";
};
export function parseChoreFocusId(value: unknown): string | null {
  return typeof value === "string" && MEMBER_ID_PATTERN.test(value) ? value : null;
}
export async function readChoreNotificationFocus(
  owner: { userId: string; familyId: string; role: string; tokenVersion: number },
  target: unknown,
): Promise<ChoreNotificationFocus | null> {
  const { readD1ChoreNotificationFocus } = await import("@/lib/cloudflare/chore-read-owner");
  return readD1ChoreNotificationFocus({ ...owner, generation: owner.tokenVersion }, target);
}
