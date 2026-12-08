import { NextRequest, NextResponse } from "next/server";
import { readD1BudgetStats } from "@/lib/cloudflare/budget";
import { authenticateWithFamily, requireParent } from "@/lib/api-auth";
import { refusePairedDevice } from "@/lib/device-route";
import { featureGate } from '@/lib/feature-gate-server';
import { parseYearMonth, utcMonthRange } from "@/lib/dates";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";

export const dynamic = "force-dynamic";

// GET — Return budget summary stats for the current month
export async function GET(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const parentError = requireParent(auth.user.role);
    if (parentError) return parentError;

    const gate = await featureGate(auth.user.family_id, 'budget');
    if (gate) return gate;

    const { searchParams } = new URL(request.url);
    const monthParam = searchParams.get("month"); // optional: YYYY-MM override
    const yearParam = searchParams.get("year"); // optional: YYYY override

    // Determine the target month (UTC calendar month)
    const now = new Date();
    let targetYear = now.getUTCFullYear();
    let targetMonth = now.getUTCMonth() + 1;

    if (monthParam !== null) {
      const parsed = parseYearMonth(monthParam);
      if (!parsed) {
        return NextResponse.json(
          { error: "month must be in YYYY-MM format" },
          { status: 400 },
        );
      }
      targetYear = parsed.year;
      targetMonth = parsed.month;
    } else if (yearParam !== null) {
      if (!/^\d{4}$/.test(yearParam)) {
        return NextResponse.json(
          { error: "year must be in YYYY format" },
          { status: 400 },
        );
      }
      targetYear = Number(yearParam);
    }

    const { start: monthStart, end: monthEnd } = utcMonthRange(
      targetYear,
      targetMonth,
    );

    const result = await readD1BudgetStats(
      { userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload?.tv ?? 0 },
      targetYear,
      targetMonth,
    );
    return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
    // 1. Aggregate income and expenses for the month
    // 2. Category breakdown for expenses (current month)
    // Fetch category details for the breakdown
    // Sort by total descending
    // Household limit: sum of every expense category's budget_limit (null
    // when none is set). Limits are not per-month, so they apply to any month.
    // 3. Recent transactions (same count as the server-rendered budget page)
    // 4. Monthly trend (last 6 months including current)
  } catch (error) {
    logRouteError("GET /api/budget/stats", error, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
