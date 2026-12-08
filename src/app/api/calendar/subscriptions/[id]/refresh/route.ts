import { readD1CalendarSubscription } from "@/lib/cloudflare/calendar-subscriptions";
import {
  protectCalendarSubscriptionResponse,
  calendarSubscriptionAccessHeld,
  type CalendarSubscriptionActor,
} from "@/lib/calendar-subscription-access";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { checkRateLimit } from "@/lib/rate-limit-db";
import {
  syncSubscriptionExclusive,
  CalendarSubscriptionSyncHeld
} from "@/lib/calendar-import/sync";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/calendar/subscriptions/[id]/refresh — parents and teens.
// Fetches the feed now (subject to a per-subscription rate limit) and returns
// the updated status plus created/updated/deleted counts. No event content.
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const role = auth.user.role;
    if (role !== "parent" && role !== "teen") {
      return NextResponse.json(
        { error: "Only parents and teens can refresh calendars" },
        { status: 403 },
      );
    }
    const { id } = await context.params;

    const actor: CalendarSubscriptionActor = {
      userId: auth.user.id, familyId: auth.user.family_id, role, generation: auth.payload.tv ?? 0,
    };
    const admitted = await readD1CalendarSubscription(actor, id);
    if (admitted.kind === "held") return calendarSubscriptionAccessHeld();
    const existing = admitted.value;
    if (!existing) {
      return NextResponse.json(
        { error: "Calendar subscription not found" },
        { status: 404 },
      );
    }

    const limit = await checkRateLimit(
      `calsub-refresh:${existing.id}`,
      6,
      10 * 60 * 1000,
    );
    if (!limit.allowed) {
      return NextResponse.json(
        {
          error: "This calendar was refreshed a moment ago. Try again shortly.",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)),
          },
        },
      );
    }

    const result = await syncSubscriptionExclusive(
      existing.id,
      actor.familyId,
      { actor },
    );
    if (!result) {
      return NextResponse.json(
        { error: "Calendar subscription not found" },
        { status: 404 },
      );
    }

    const status = await readD1CalendarSubscription(actor, existing.id);
    if (status.kind === "held") return calendarSubscriptionAccessHeld();
    return protectCalendarSubscriptionResponse(actor, "refresh", NextResponse.json({ result, subscription: status.value }));
  } catch (cause) {
    if (cause instanceof CalendarSubscriptionSyncHeld) {
      if (cause.reason === "access") return calendarSubscriptionAccessHeld();
      return NextResponse.json({ error: "The original calendar changed. Check its status before refreshing again.", code: "CALENDAR_SUBSCRIPTION_SOURCE_CHANGED" },
        { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    console.error("Error refreshing calendar subscription");
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
