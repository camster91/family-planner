import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqualStr } from "@/lib/constant-time";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { scheduledJobSecret } from "@/lib/scheduled-job-secret";
import { getD1Database } from "@/lib/cloudflare/database";
import { expandAllD1RecurringChores } from "@/lib/cloudflare/recurring-chores";
import { pruneAllD1LegacyAnalytics } from "@/lib/cloudflare/legacy-analytics";
import { cleanupRateLimits } from "@/lib/rate-limit-db";
import {
  isCalendarAutoSyncEnabled,
  refreshStaleD1CalendarConnections,
  type CalendarAutoSyncReport,
} from "@/lib/cloudflare/calendar-auto-sync";

export const dynamic = "force-dynamic";

// POST /api/cron/recurring-chores — expand recurring chores for all families
// and delete every household's legacy page-visit rows past their 90-day
// retention (src/lib/legacy-analytics.ts) and expired rate-limit counters,
// whose keys hold IP and email addresses (src/lib/rate-limit-db.ts). The
// privacy page promises both. When CALENDAR_AUTO_SYNC_ENABLED is exactly "1"
// it also refreshes stale two-way calendar connections
// (src/lib/cloudflare/calendar-auto-sync.ts); off by default.
// Requires an x-cron-secret header matching CRON_SECRET, or the value derived
// from JWT_SECRET when CRON_SECRET is unset (src/lib/scheduled-job-secret.ts).
export async function POST(request: NextRequest) {
  try {
    const cronSecret = scheduledJobSecret({
      CRON_SECRET: process.env.CRON_SECRET,
      JWT_SECRET: process.env.JWT_SECRET,
    });
    if (!cronSecret) {
      return NextResponse.json(
        { error: "Cron not configured" },
        { status: 500 },
      );
    }

    const providedSecret = request.headers.get("x-cron-secret");
    // Constant-time compare (#184). `!==` on a secret leaks length and prefix
    // through timing; the CSRF helper in this codebase already uses
    // timingSafeEqual for the same reason.
    if (!providedSecret || !timingSafeEqualStr(providedSecret, cronSecret)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Expand recurring chores for all families. One family's failure (bad
    // data, a transient database error) must not stop the others: log it with
    // the shared content-minimal route logger and carry on.
    const families =
      (
                    await (
                      await getD1Database()
                    )
                      .prepare('SELECT id FROM "Family" ORDER BY id ASC')
                      .all<{ id: string }>()
                  ).results;
    const results: Array<{ familyId: string; inserted: number }> = [];
    const requestId = getRequestId(request);
    let processed = 0;
    let failed = 0;

    for (const family of families) {
      try {
        const inserted =
          await expandAllD1RecurringChores(
                            family.id,
                            new Date(),
                            await getD1Database(),
                          );
        processed++;
        if (inserted > 0) {
          results.push({ familyId: family.id, inserted });
        }
      } catch (error) {
        failed++;
        logRouteError(
          "POST /api/cron/recurring-chores (family)",
          error,
          requestId,
        );
      }
    }

    // Retention housekeeping, independent of chore expansion: a failure is
    // logged and reported, never allowed to hide the expansion results.
    let legacyAnalyticsPruned: number | null = null;
    try {
      legacyAnalyticsPruned =
        await pruneAllD1LegacyAnalytics(await getD1Database());
    } catch (error) {
      logRouteError(
        "POST /api/cron/recurring-chores (legacy analytics retention)",
        error,
        requestId,
      );
    }

    let rateLimitsCleared: number | null = null;
    try {
      rateLimitsCleared = await cleanupRateLimits();
    } catch (error) {
      logRouteError(
        "POST /api/cron/recurring-chores (rate-limit cleanup)",
        error,
        requestId,
      );
    }

    // Calendar refresh, off unless the owner turns it on. Like the
    // housekeeping above, a failure is logged and reported, never allowed to
    // hide the expansion results. Per-connection provider errors are normal
    // (they show up in Settings) and only appear in the counts.
    const calendarAutoSyncEnabled = isCalendarAutoSyncEnabled();
    let calendarAutoSync: CalendarAutoSyncReport | null = null;
    if (calendarAutoSyncEnabled) {
      try {
        calendarAutoSync = await refreshStaleD1CalendarConnections();
      } catch (error) {
        logRouteError(
          "POST /api/cron/recurring-chores (calendar auto-sync)",
          error,
          requestId,
        );
      }
    }

    return NextResponse.json({
      success:
        failed === 0 &&
        legacyAnalyticsPruned !== null &&
        rateLimitsCleared !== null &&
        (!calendarAutoSyncEnabled || calendarAutoSync !== null),
      legacyAnalyticsPruned,
      rateLimitsCleared,
      calendarAutoSync: calendarAutoSyncEnabled
        ? calendarAutoSync
        : { skipped: "disabled" },
      processed,
      failed,
      families: results.length,
      details: results,
    });
  } catch (error) {
    logRouteError(
      "POST /api/cron/recurring-chores",
      error,
      getRequestId(request),
    );
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
