import type { HealthRow } from "@/lib/calendar-sync/health";
import { getD1Database, type D1Store } from "./database";

type Row = {
  provider: string;
  status: string;
  has_calendar: number;
  failure_count: number | null;
  last_success_at: number | null;
  last_synced_at: number | null;
  created_at: number | null;
  last_error_code: string | null;
};

/**
 * Every connection's health columns, across households, for the owner's
 * aggregate (GET /api/ops/calendar-sync-health). No ids, names, calendar
 * names or tokens are selected: the calendar id is reduced to a flag.
 */
export async function readD1CalendarSyncHealthRows(
  database?: D1Store,
): Promise<HealthRow[]> {
  const db = (database ?? (await getD1Database())).withSession("first-primary");
  const rows = await db
    .prepare(
      `SELECT provider,status,CASE WHEN calendar_id IS NULL THEN 0 ELSE 1 END AS has_calendar,
        failure_count,last_success_at,last_synced_at,created_at,last_error_code
       FROM "CalendarConnection"`,
    )
    .all<Row>();
  return rows.results.map((r) => ({
    provider: r.provider,
    status: r.status,
    has_calendar: Boolean(r.has_calendar),
    failure_count: r.failure_count ?? 0,
    last_success_at: r.last_success_at,
    last_synced_at: r.last_synced_at,
    created_at: r.created_at,
    last_error_code: r.last_error_code,
  }));
}
