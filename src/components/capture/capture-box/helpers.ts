import type * as React from "react";
import { CalendarDays, ClipboardList, ListPlus } from "lucide-react";
import { localDateTimeToISO } from "@/lib/dates";
import type { CaptureMessage } from "@/i18n/capture";
import type {
  CaptureTextReview,
  CaptureEventReview,
} from "@/lib/capture-review-contract";
import type {
  CaptureRecoveryAction,
  CaptureRecoveryEnvelope,
  RecoveryStorage,
} from "@/lib/capture-recovery";

// Pure helpers and shared types for CaptureBox. No React state lives here.

// Capture returns local wall-clock times without an offset ("2026-10-06T15:00").
// Convert them in the browser to an instant so the server (UTC) stores the time
// the family meant, as the preview shows it. Times that already carry an
// offset parse the same way.
export function toInstant(value: string | undefined): string | undefined {
  if (!value) return value;
  return localDateTimeToISO(value) ?? value;
}

export type DraftKind = CaptureTextReview["kind"];
export type Draft = CaptureTextReview;
export type PhotoEvent = CaptureEventReview;

export class CaptureClientError extends Error {
  constructor(readonly key: CaptureMessage) {
    super(key);
    this.name = "CaptureClientError";
  }
}

export function recoveryBoundaryErrorKind(
  error: unknown,
): "access" | "storage" | null {
  if (!(error instanceof CaptureClientError)) return null;
  if (error.key === "recoveryAccessUnavailable") return "access";
  if (error.key === "recoveryStorageUnavailable") return "storage";
  return null;
}

export const KIND_MESSAGE: Record<DraftKind, CaptureMessage> = {
  event: "event",
  task: "task",
  listitem: "listItem",
};

export const KIND_ICON: Record<DraftKind, React.ElementType> = {
  event: CalendarDays,
  task: ClipboardList,
  listitem: ListPlus,
};

export function friendlyTime(
  iso: string | undefined,
  locale: "en" | "es",
  noDate: string,
): string {
  if (!iso) return noDate;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale === "es" ? "es-ES" : "en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export type RecoveryIdentity = { userId: string; familyId: string };
export type CaptureAvailability = "available" | "unavailable" | "retry";

export function eventPayload(
  value: Pick<
    Draft | PhotoEvent,
    "title" | "start_time" | "end_time" | "location" | "event_type"
  >,
) {
  return {
    title: value.title.trim(),
    start_time: toInstant(value.start_time),
    ...(value.end_time ? { end_time: toInstant(value.end_time) } : {}),
    ...(value.location ? { location: value.location.trim() } : {}),
    event_type: value.event_type || "other",
  };
}

export function recoveryActionFor(action: CaptureRecoveryAction): string {
  return action === "event.create" ? "/api/events" : "/api/capture/grocery";
}

export function recoveryTitle(
  row: CaptureRecoveryEnvelope,
  calendarEvent: string,
  groceryItem: string,
): string {
  return row.title || (row.kind === "event" ? calendarEvent : groceryItem);
}

export function browserRecoveryStorage(): RecoveryStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export type CaptureMsg = (
  key: CaptureMessage,
  params?: Record<string, string | number>,
) => string;
