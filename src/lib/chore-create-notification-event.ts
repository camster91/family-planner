import { readPrivateNotificationDispatchWindow } from "@/lib/notification-event-policy";

/** No default duration is invented. Both private acknowledgements and a reviewed
 * positive dispatch window (at most the existing receipt horizon) are required.
 * Misconfigured opted-in mode fails before creation rather than falling back.
 */
export function choreCreateNotificationDispatchWindow(): number | null {
  return readPrivateNotificationDispatchWindow("CHORE_CREATE_NOTIFICATION_EVENTS_ENABLED", "CHORE_CREATE_NOTIFICATION_DISPATCH_MS");
}
