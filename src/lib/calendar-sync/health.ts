// Calendar sync health (#264 follow-up): when is a connection "broken"
// enough to tell a parent, and what the owner sees in aggregate.
//
// Pure and backend-neutral: the PostgreSQL engine (sync.ts) and the D1
// engine (src/lib/cloudflare/calendar-two-way-sync.ts) both feed it the same
// few columns. No ids, names, emails or event content pass through here.
//
// Thresholds follow how sync is started (docs/runbooks/CALENDAR_SYNC.md):
// there is no scheduler, a calendar syncs when someone opens the family
// calendar (at most every 5 minutes) or presses "Sync now". So failures are
// counted per attempt, not per hour:
// - reauth_required is shown at once: it never heals without the member.
// - Other errors (network, rate limit, timeout) are often transient. They
//   are shown after FAILING_AFTER_FAILURES attempts in a row fail, or once
//   the calendar has had no successful sync for FAILING_AFTER_MS.
// - A connection that reports "ok" but has not succeeded for STALE_AFTER_MS
//   (7 days, the same as the cursor's maximum age) is "stale": sync is not
//   running for it at all (for example the provider was switched off).

import { log } from "@/lib/logger";

export const FAILING_AFTER_FAILURES = 3;
export const FAILING_AFTER_MS = 24 * 60 * 60 * 1000;
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * - ok: syncing, or a single recent error that may heal on its own.
 * - setup: connected but no calendar chosen yet (not a failure).
 * - needs_reconnect: access was revoked or expired; the member must reconnect.
 * - failing: repeated errors, or no success for a day while erroring.
 * - stale: no successful sync for a week.
 */
export const SYNC_HEALTH = [
  "ok",
  "setup",
  "needs_reconnect",
  "failing",
  "stale",
] as const;
export type SyncHealth = (typeof SYNC_HEALTH)[number];

/** Health states a parent is told about. */
export function isAlerting(health: SyncHealth): boolean {
  return (
    health === "needs_reconnect" || health === "failing" || health === "stale"
  );
}

type When = Date | string | number | null | undefined;

export interface HealthInput {
  status: string | null | undefined;
  calendar_id?: string | null;
  /** Present-or-not is all that matters when the caller only has a flag. */
  has_calendar?: boolean;
  failure_count?: number | null;
  last_success_at?: When;
  last_synced_at?: When;
  created_at?: When;
}

function ms(value: When): number | null {
  if (value === null || value === undefined) return null;
  const n = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(n) ? n : null;
}

/** The moment sync last worked, or when the connection was made if never. */
export function lastSuccessMs(c: HealthInput): number | null {
  return ms(c.last_success_at) ?? ms(c.created_at);
}

export function connectionHealth(c: HealthInput, now: Date | number): SyncHealth {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const hasCalendar = c.has_calendar ?? Boolean(c.calendar_id);
  if (c.status === "reauth_required") return "needs_reconnect";
  if (!hasCalendar) return "setup";
  const since = lastSuccessMs(c);
  const age = since === null ? 0 : nowMs - since;
  if (c.status === "error") {
    if ((c.failure_count ?? 0) >= FAILING_AFTER_FAILURES) return "failing";
    if (age >= FAILING_AFTER_MS) return "failing";
    return "ok";
  }
  if (c.status === "ok") {
    // Rows from before last_success_at existed fall back to the last attempt.
    const okSince = ms(c.last_success_at) ?? ms(c.last_synced_at) ?? since;
    if (okSince !== null && nowMs - okSince >= STALE_AFTER_MS) return "stale";
  }
  return "ok";
}

/**
 * One structured line per change into (or out of) a parent-visible failure.
 * Provider, health, status, a fixed error code and a count only: no
 * connection, household or member id, no name, email, token or event text.
 */
export function logHealthTransition(
  provider: string,
  before: SyncHealth,
  after: SyncHealth,
  detail: { status: string; code: string | null; failures: number },
): void {
  if (before === after) return;
  if (isAlerting(after)) {
    log.warn("calendar_sync.unhealthy", {
      provider,
      health: after,
      previous: before,
      status: detail.status,
      code: detail.code,
      failures: detail.failures,
    });
  } else if (isAlerting(before) && after === "ok") {
    log.info("calendar_sync.recovered", { provider, previous: before });
  }
}

/** Owner-facing aggregate. Counts only; never ids or household data. */
export interface SyncHealthReport {
  generated_at: string;
  thresholds: {
    failing_after_failures: number;
    failing_after_hours: number;
    stale_after_days: number;
  };
  total: number;
  by_health: Record<SyncHealth, number>;
  by_provider: Record<
    string,
    { total: number; status: Record<string, number>; health: Record<SyncHealth, number> }
  >;
  /** Among connections with a calendar chosen. Null when there are none. */
  oldest_last_success_age_seconds: number | null;
  /** Fixed codes of connections currently in error or needing reconnect. */
  error_codes: Record<string, number>;
}

export interface HealthRow extends HealthInput {
  provider: string;
  last_error_code?: string | null;
}

const KNOWN_STATUS = new Set(["pending", "ok", "error", "reauth_required"]);
const CODE_RE = /^[a-z_]{1,32}$/;

function emptyHealth(): Record<SyncHealth, number> {
  return { ok: 0, setup: 0, needs_reconnect: 0, failing: 0, stale: 0 };
}

export function summarizeSyncHealth(
  rows: HealthRow[],
  now: Date,
): SyncHealthReport {
  const nowMs = now.getTime();
  const byHealth = emptyHealth();
  const byProvider: SyncHealthReport["by_provider"] = {};
  const errorCodes: Record<string, number> = {};
  let oldest: number | null = null;
  for (const row of rows) {
    // Bucket unexpected values instead of echoing stored strings.
    const provider = CODE_RE.test(row.provider) ? row.provider : "other";
    const status =
      row.status && KNOWN_STATUS.has(row.status) ? row.status : "other";
    const health = connectionHealth(row, nowMs);
    byHealth[health]++;
    const p = (byProvider[provider] ??= {
      total: 0,
      status: {},
      health: emptyHealth(),
    });
    p.total++;
    p.status[status] = (p.status[status] ?? 0) + 1;
    p.health[health]++;
    if (status === "error" || status === "reauth_required") {
      const code =
        row.last_error_code && CODE_RE.test(row.last_error_code)
          ? row.last_error_code
          : "unknown";
      errorCodes[code] = (errorCodes[code] ?? 0) + 1;
    }
    if (row.has_calendar ?? Boolean(row.calendar_id)) {
      const since = lastSuccessMs(row);
      if (since !== null && (oldest === null || since < oldest)) oldest = since;
    }
  }
  return {
    generated_at: now.toISOString(),
    thresholds: {
      failing_after_failures: FAILING_AFTER_FAILURES,
      failing_after_hours: FAILING_AFTER_MS / 3_600_000,
      stale_after_days: STALE_AFTER_MS / 86_400_000,
    },
    total: rows.length,
    by_health: byHealth,
    by_provider: byProvider,
    oldest_last_success_age_seconds:
      oldest === null ? null : Math.max(0, Math.floor((nowMs - oldest) / 1000)),
    error_codes: errorCodes,
  };
}
