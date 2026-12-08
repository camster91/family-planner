export type NotificationEventActor = { userId: string; familyId: string; role: string; tokenVersion: number };
export function notificationEventAdmissionEnabled() {
  return process.env.NOTIFICATION_EVENT_ADMISSION_ENABLED === "1";
}
