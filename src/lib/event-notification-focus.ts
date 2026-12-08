import { CALENDAR_OWNER_PROTOCOL } from "@/lib/calendar-read-owner";
import { readD1EventNotificationFocus } from "@/lib/cloudflare/calendar-events";
import { MEMBER_ID_PATTERN } from "@/lib/member-identity-schema";
export type EventNotificationFocus = { id: string; title: string; start: string; end: string };
export async function readEventNotificationFocus(
  owner: { userId: string; familyId: string; role: string; tokenVersion: number },
  target: unknown,
): Promise<EventNotificationFocus | null> {
  const actor = Object.freeze({ ...owner });
  if (typeof target !== "string" || !MEMBER_ID_PATTERN.test(target) ||
    !["parent", "teen"].includes(actor.role) || !Number.isSafeInteger(actor.tokenVersion) || actor.tokenVersion < 0) return null;
  return readD1EventNotificationFocus({ protocol: CALENDAR_OWNER_PROTOCOL,
    actorId: actor.userId, familyId: actor.familyId, role: actor.role, generation: actor.tokenVersion }, target);
}
