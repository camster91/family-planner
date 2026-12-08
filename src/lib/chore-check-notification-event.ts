import { readPrivateNotificationDispatchWindow } from "@/lib/notification-event-policy";

export function choreCheckNotificationDispatchWindow() {
  return readPrivateNotificationDispatchWindow("CHORE_CHECK_NOTIFICATION_EVENTS_ENABLED", "CHORE_CHECK_NOTIFICATION_DISPATCH_MS");
}
