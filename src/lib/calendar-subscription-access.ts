import { renewD1CalendarSubscriptionActor } from "@/lib/cloudflare/calendar-subscriptions";
import { NextResponse } from "next/server";
export type CalendarSubscriptionActor = {
  userId: string;
  familyId: string;
  role: string;
  generation: number;
};
type Mode = "read" | "create" | "manage" | "refresh";

export function calendarSubscriptionAccessHeld(unconfirmed = false): NextResponse {
  return NextResponse.json({
    error: "Calendar access could not be confirmed. A requested change may already have saved.",
    code: unconfirmed ? "CALENDAR_SUBSCRIPTION_ACCESS_UNCONFIRMED" : "CALENDAR_SUBSCRIPTION_ACCESS_CHANGED",
  }, { status: unconfirmed ? 503 : 401, headers: { "Cache-Control": "private, no-store" } });
}

/** Renew once more after reads/effects; a held success may already have committed. */
export async function protectCalendarSubscriptionResponse(
  original: CalendarSubscriptionActor,
  mode: Mode,
  response: NextResponse,
): Promise<NextResponse> {
  response.headers.set("Cache-Control", "private, no-store");
  if (!response.ok) return response;
  try {
    const renewed = { kind: await renewD1CalendarSubscriptionActor(original, mode) ? "data" : "held" };
    return renewed.kind === "held" ? calendarSubscriptionAccessHeld() : response;
  } catch { return calendarSubscriptionAccessHeld(true); }
}
