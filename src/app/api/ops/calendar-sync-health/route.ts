import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { timingSafeEqualStr } from "@/lib/constant-time";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { storageBackend } from "@/lib/storage-backend";
import { readD1CalendarSyncHealthRows } from "@/lib/cloudflare/calendar-sync-health";
import {
  summarizeSyncHealth,
  type HealthRow,
} from "@/lib/calendar-sync/health";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

// GET /api/ops/calendar-sync-health — owner-only aggregate of calendar sync
// health across every household (see src/lib/calendar-sync/health.ts for the
// thresholds). Counts only: connections by provider and status/health, the
// oldest time since a successful sync, and error-code counts. Never a
// household, member, connection or calendar id, name, email or event text.
//
// Protected exactly like /api/cron/*: the `x-cron-secret` header must match
// CRON_SECRET (constant-time). Unset is 500 (fail closed), wrong or missing is
// 401. The secret is never logged or echoed. No new secret is introduced.
export async function GET(request: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
      return NextResponse.json(
        { error: "Ops endpoint not configured" },
        { status: 500, headers: NO_STORE },
      );
    }
    const providedSecret = request.headers.get("x-cron-secret");
    if (!providedSecret || !timingSafeEqualStr(providedSecret, cronSecret)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE },
      );
    }

    let rows: HealthRow[];
    if (storageBackend() === "d1") {
      rows = await readD1CalendarSyncHealthRows();
    } else {
      const found: Array<HealthRow & { calendar_id?: string | null }> =
        await prisma!.calendarConnection.findMany({
          select: {
            provider: true,
            status: true,
            calendar_id: true,
            failure_count: true,
            last_success_at: true,
            last_synced_at: true,
            created_at: true,
            last_error_code: true,
          },
        });
      // The provider calendar id is reduced to a flag before anything else.
      rows = found.map(({ calendar_id, ...rest }) => ({
        ...rest,
        has_calendar: Boolean(calendar_id),
      }));
    }

    return NextResponse.json(summarizeSyncHealth(rows, new Date()), {
      headers: NO_STORE,
    });
  } catch (error) {
    logRouteError(
      "GET /api/ops/calendar-sync-health",
      error,
      getRequestId(request),
    );
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500, headers: NO_STORE },
    );
  }
}
