import { mutateD1Event, D1EventReceiptError } from "@/lib/cloudflare/event-mutations";
import { recordBetaMetric } from "@/lib/beta-metrics";
import { readD1CalendarEvents } from "@/lib/cloudflare/calendar-events";
import { CALENDAR_OWNER_HEADER, CALENDAR_OWNER_PROTOCOL, readCalendarOwner, sameCalendarOwner, type CalendarReadOwner } from "@/lib/calendar-read-owner";
import { assistantDeleteTargetGuard } from "@/lib/assistant-delete-target";
import {
  assistantSourceGuard,
  AssistantSourceRefused,
} from "@/lib/assistant-source-proof";
import { guardReviewDocumentSubmission } from "@/lib/review-document-submit-server";
import { withRouteTelemetry } from "@/lib/route-telemetry";
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateWithFamily,
  requireParent,
} from "@/lib/api-auth";
import {
  createEventSchema,
  updateEventSchema,
  deleteEventSchema,
} from "@/lib/validations";
import { readIdempotencyKey, idempotencyError } from "@/lib/idempotency";
import { updatePersonEvent } from "@/lib/person-event-update";
import { topUpHouseholdEventSeries } from "@/lib/event-series-top-up";
import { readD1EventRepeat } from "@/lib/cloudflare/event-series";
import { getD1Database } from "@/lib/cloudflare/database";
import { deleteD1EventFollowing } from "@/lib/cloudflare/event-series-edit";
import { logRouteError } from "@/lib/api-error";
import { ALL_DAY_INVALID, validAllDayRange } from "@/lib/all-day";
import { getRequestId } from "@/lib/request-id";
import {
  CalendarRangeError,
  encodeCalendarCursor,
  parseCalendarRange,
} from "@/lib/calendar-planning/range";

export const dynamic = "force-dynamic";

/** GET without `upcoming`: how far back the list reaches (by event end). */
const LIST_WINDOW_PAST_DAYS = 30;

// GET - List events for the user's family, or fetch one with ?id=
export const GET = withRouteTelemetry("/api/events", handleGET);

async function handleGET(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const original: Readonly<CalendarReadOwner> = Object.freeze({ protocol: CALENDAR_OWNER_PROTOCOL, actorId: auth.user.id, familyId: auth.user.family_id,
      role: auth.user.role, generation: auth.payload.tv ?? 0 });
    const scopeChanged = () => NextResponse.json({
      error: "Your account or household changed. Reload the calendar.", code: "EVENT_SCOPE_CHANGED",
    }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    // Old clients may omit comparison metadata. A client that supplies it must
    // never silently rebind its original read to a different current owner.
    const expected = request.headers.get(CALENDAR_OWNER_HEADER);
    if (expected !== null && !sameCalendarOwner(readCalendarOwner(expected), original)) return scopeChanged();
    const reply = async (body: unknown) => {
      const [current, refused] = await authenticateWithFamily(request);
      if (refused) { refused.headers.set("Cache-Control", "private, no-store"); return refused; }
      if (current.user.id !== original.actorId || current.user.family_id !== original.familyId ||
        current.user.role !== original.role || (current.payload.tv ?? 0) !== original.generation)
        return scopeChanged();
      return NextResponse.json(body, { headers: { "Cache-Control": "private, no-store",
        [CALENDAR_OWNER_HEADER]: JSON.stringify(original) } });
    };

    const { searchParams } = new URL(request.url);

    const id = searchParams.get("id");
    if (searchParams.has("id")) {
      if (!id || searchParams.getAll("id").length !== 1)
        return NextResponse.json({ error: "Invalid event target" }, { status: 400 });
      const [event] = await readD1CalendarEvents(original, { id });
      if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });
      const repeat = await readD1EventRepeat((await getD1Database()).withSession("first-primary"), original.familyId, event.series_id);
      return await reply({ event: { ...event, repeat } });
    }

    let range;
    try {
      range = parseCalendarRange(searchParams, original.familyId);
    } catch (error) {
      if (error instanceof CalendarRangeError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
    if (range) {
      const { start, end, limit, after } = range;
      // Repeating events are written ahead on read, never by a scheduler.
      await topUpHouseholdEventSeries(original.familyId, new Date(), end.getTime());
      const events = await readD1CalendarEvents(original, { range });
      const page = events.slice(0, limit);
      const hasMore = events.length > limit;
      return await reply({
        events: page,
        nextCursor: hasMore
          ? encodeCalendarCursor(
              original.familyId,
              range,
              page[page.length - 1],
            )
          : null,
        hasMore,
      });
    }

    const upcoming = searchParams.get("upcoming") === "true";
    await topUpHouseholdEventSeries(original.familyId);

    // `upcoming=true`: events starting from now. Otherwise a recent window:
    // events that end no earlier than LIST_WINDOW_PAST_DAYS ago (so ongoing
    // and recently finished ones are included), oldest first. Without the
    // window the list was the household's 100 OLDEST events ever, which hid
    // everything current once a household had more than 100.
    const where: Record<string, unknown> = { family_id: original.familyId };
    if (upcoming) {
      where.start_time = { gte: new Date() };
    } else {
      // A repeating event is one row holding its first occurrence, so keep
      // every repeating event regardless of when the first one ended.
      where.OR = [
        {
          end_time: {
            gte: new Date(
              Date.now() - LIST_WINDOW_PAST_DAYS * 24 * 60 * 60 * 1000,
            ),
          },
        },
        { recurrence: { not: null } },
      ];
    }

    const events = await readD1CalendarEvents(original, { upcoming });

    // Imported events carry `source` ({ subscription_id, name, color }) and are read-only (#232).
    return await reply({
      events: events,
    });
  } catch (error) {
    logRouteError("GET /api/events", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// POST - Create an event
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const reviewRefusal = guardReviewDocumentSubmission(
      request,
      auth,
      "event.create",
    );
    if (reviewRefusal) return reviewRefusal;

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = createEventSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }

    const { start_time, end_time } = parsed.data;

    const startDate = new Date(start_time);
    const endDate = end_time ? new Date(end_time) : startDate;

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return NextResponse.json(
        { error: "Invalid start or end time" },
        { status: 400 },
      );
    }

    if (endDate < startDate) {
      return NextResponse.json(
        { error: "End time must be after start time" },
        { status: 400 },
      );
    }
    // Refused before any write or receipt, on both stores.
    if (parsed.data.all_day && !validAllDayRange(startDate.getTime(), endDate.getTime()))
      return NextResponse.json(ALL_DAY_INVALID.body, { status: ALL_DAY_INVALID.status });

    const actor = {
      familyId: auth.user.family_id, userId: auth.user.id,
      tokenVersion: auth.payload.tv ?? 0, name: auth.user.name,
    };
    const sourceGuard = assistantSourceGuard(
      request,
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload?.tv ?? 0,
      },
      "event_create",
    );
    const result = await mutateD1Event({ userId: actor.userId, familyId: actor.familyId, generation: actor.tokenVersion, name: actor.name, role: auth.user.role },
      { kind: "create", input: parsed.data }, key, { sourceGuard });
    if (result.created) await recordBetaMetric(actor.familyId, "event_created");
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store", ...(result.replayed ? { "Idempotency-Replayed": "true" } : {}) } });
  } catch (error) {
    if (error instanceof AssistantSourceRefused) return error.response();
    if (error instanceof D1EventReceiptError) return idempotencyError(error.code);
    logRouteError("POST /api/events", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// PATCH - Update an event (family-scoped)
export async function PATCH(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = updateEventSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 },
      );
    }

    const result = await updatePersonEvent({
      userId: auth.user.id, familyId: auth.user.family_id, tokenVersion: auth.payload.tv ?? 0,
    }, parsed.data);
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    logRouteError("PATCH /api/events", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// DELETE - Delete an event (family-scoped)
export async function DELETE(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = deleteEventSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "eventId is required" },
        { status: 400 },
      );
    }

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    };
    const kind = "event_delete" as const;
    const sourceGuard = assistantSourceGuard(request, actor, kind);
    const targetGuard = assistantDeleteTargetGuard(
      request,
      actor,
      kind,
      parsed.data.eventId,
      Boolean(sourceGuard),
    );
    // "This and later events": a direct person action only. It is absolute
    // (a repeat finds nothing left to delete), so it needs no receipt, and an
    // assistant-reviewed delete always names exactly one event.
    if (parsed.data.series_scope === "following") {
      if (sourceGuard || targetGuard)
        return NextResponse.json({ error: "Only one event can be deleted from a reviewed suggestion" }, { status: 400 });
      const editor = { userId: actor.userId, familyId: actor.familyId, tokenVersion: actor.generation };
      const result = await deleteD1EventFollowing(editor, parsed.data.eventId);
      return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
    }
    const result = await mutateD1Event(actor, { kind: "delete", eventId: parsed.data.eventId }, key, { sourceGuard, targetGuard });
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store", ...(result.replayed ? { "Idempotency-Replayed": "true" } : {}) } });
  } catch (error) {
    if (error instanceof AssistantSourceRefused) return error.response();
    if (error instanceof D1EventReceiptError) return idempotencyError(error.code);
    logRouteError("DELETE /api/events", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
