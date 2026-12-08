// Stale two-way calendar refresh on D1 (#264 follow-up). The D1 version of
// the old PostgreSQL page-visit refresh (refreshStaleConnections in the
// retired src/lib/calendar-sync/sync.ts), run from the daily cron route
// instead of a page load, and only when CALENDAR_AUTO_SYNC_ENABLED is exactly
// "1". Off by default: the owner decision is in
// docs/product/CALENDAR_INTEROPERABILITY.md ("Daily background sync").
//
// - Picks connections whose last sync attempt is older than the threshold,
//   stalest first, in one bounded batch, and only for providers that are
//   configured (so unconfigured rows never block the queue).
// - Each connection is synced as its owner, a parent of the same household,
//   with the same per-connection function "Sync now" uses
//   (syncD1CalendarConnectionExclusive). Every write in it is scoped to that
//   household and guarded by the owner's token version and the connection's
//   generation, and it records last_synced_at, failure_count and the health
//   transition exactly as "Sync now" does.
// - A D1 lease per connection (calsync-auto:<id>, one per threshold window)
//   stops two overlapping runs from syncing the same connection twice.
// - One connection's failure is counted and logged, never allowed to stop
//   the others. Logs hold counts, provider names and error identities only:
//   no connection, household or member id, no name, email, token or event.

import { log, describeError } from "@/lib/logger";
import {
  getProviderConfig,
  isProvider,
  PROVIDERS,
  type Provider,
  type ProviderConfig,
} from "@/lib/calendar-sync/config";
import { getD1Database, type D1Store } from "./database";
import { checkD1RateLimit } from "./rate-limit";
import { syncD1CalendarConnectionExclusive } from "./calendar-two-way-sync";

export const CALENDAR_AUTO_SYNC_ENV = "CALENDAR_AUTO_SYNC_ENABLED";
/** A connection synced (or attempted) within this window is left alone. */
export const CALENDAR_AUTO_SYNC_STALE_MS = 12 * 60 * 60 * 1000;
/** Most connections one run will sync, across all households. */
export const CALENDAR_AUTO_SYNC_MAX_CONNECTIONS = 20;
/** No new sync starts after this much wall-clock time in one run. */
export const CALENDAR_AUTO_SYNC_TIME_BUDGET_MS = 5 * 60 * 1000;

type SyncDeps = NonNullable<Parameters<typeof syncD1CalendarConnectionExclusive>[2]>;

export type CalendarAutoSyncDeps = Omit<SyncDeps, "database" | "now"> & {
  database?: D1Store;
  now?: Date;
  limit?: number;
  staleMs?: number;
  timeBudgetMs?: number;
  /** Wall clock for the time budget; tests pass a fake. */
  clock?: () => number;
  sync?: typeof syncD1CalendarConnectionExclusive;
};

export interface CalendarAutoSyncReport {
  /** Stale connections picked for this run. */
  considered: number;
  /** Sync runs that returned a result (any status). */
  synced: number;
  /** Already leased by an overlapping run, or left for the next run. */
  skipped: number;
  /** Runs that threw; the next connection still ran. */
  failed: number;
  /** Result status counts: ok, error, reauth_required, superseded, ... */
  statuses: Record<string, number>;
}

/** Only exactly "1" turns it on. Unset, "true", "yes" or " 1" stay off. */
export function isCalendarAutoSyncEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[CALENDAR_AUTO_SYNC_ENV] === "1";
}

type StaleRow = {
  id: string;
  family_id: string;
  user_id: string;
  provider: string;
  role: string;
  token_version: number;
};

export async function refreshStaleD1CalendarConnections(
  deps: CalendarAutoSyncDeps = {},
): Promise<CalendarAutoSyncReport> {
  const {
    database,
    now = new Date(),
    limit = CALENDAR_AUTO_SYNC_MAX_CONNECTIONS,
    staleMs = CALENDAR_AUTO_SYNC_STALE_MS,
    timeBudgetMs = CALENDAR_AUTO_SYNC_TIME_BUDGET_MS,
    clock = Date.now,
    sync = syncD1CalendarConnectionExclusive,
    ...syncDeps
  } = deps;
  const db = database ?? (await getD1Database());
  const report: CalendarAutoSyncReport = {
    considered: 0,
    synced: 0,
    skipped: 0,
    failed: 0,
    statuses: {},
  };
  const configFor: (p: Provider) => ProviderConfig | null =
    syncDeps.configFor ?? getProviderConfig;
  const providers = PROVIDERS.filter((p) => configFor(p) !== null);
  if (providers.length === 0 || limit <= 0) return report;

  // Owner must still be a parent of the same household; the sync's own
  // guards re-check this (and the token version) on every write.
  const placeholders = providers.map((_, i) => `?${i + 3}`).join(",");
  const rows = (
    await db
      .withSession("first-primary")
      .prepare(
        `SELECT c.id,c.family_id,c.user_id,c.provider,u.role,u.token_version
       FROM "CalendarConnection" c
       JOIN "User" u ON u.id=c.user_id AND u.family_id=c.family_id AND u.role='parent'
       JOIN "Family" f ON f.id=c.family_id
       WHERE c.calendar_id IS NOT NULL AND c.status<>'reauth_required'
         AND (c.last_synced_at IS NULL OR c.last_synced_at<?1)
         AND c.provider IN (${placeholders})
       ORDER BY c.last_synced_at IS NOT NULL, c.last_synced_at ASC, c.id ASC
       LIMIT ?2`,
      )
      .bind(now.getTime() - staleMs, limit, ...providers)
      .all<StaleRow>()
  ).results;
  report.considered = rows.length;

  const started = clock();
  for (const row of rows) {
    if (clock() - started >= timeBudgetMs) {
      report.skipped++;
      continue;
    }
    const provider = isProvider(row.provider) ? row.provider : "other";
    try {
      const lease = await checkD1RateLimit(
        db,
        `calsync-auto:${row.id}`,
        1,
        staleMs,
        now.getTime(),
      );
      if (!lease.allowed) {
        report.skipped++;
        continue;
      }
      const result = await sync(
        {
          userId: row.user_id,
          familyId: row.family_id,
          role: row.role,
          generation: Number(row.token_version) || 0,
        },
        row.id,
        { ...syncDeps, database: db, now },
      );
      report.synced++;
      const status = result ? result.status : "gone";
      report.statuses[status] = (report.statuses[status] ?? 0) + 1;
    } catch (error) {
      report.failed++;
      log.warn("calendar_auto_sync.connection_failed", {
        provider,
        ...describeError(error),
      });
    }
  }

  log.info("calendar_auto_sync.finished", {
    considered: report.considered,
    synced: report.synced,
    skipped: report.skipped,
    failed: report.failed,
    statuses: report.statuses,
  });
  return report;
}
