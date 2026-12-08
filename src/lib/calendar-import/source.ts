// Helpers for showing and protecting imported (read-only) events (#232).

export const EVENT_READ_ONLY_CODE = "EVENT_READ_ONLY";
export const EVENT_READ_ONLY_MESSAGE =
  "This event comes from a subscribed calendar and is read-only here. Change it in the original calendar.";

export interface EventSource {
  subscription_id: string;
  name: string;
  color: string | null;
}
