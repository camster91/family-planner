import { type CalendarSubscriptionActor } from "@/lib/calendar-subscription-access";
// Sync engine for read-only ICS subscriptions (#232).
//
// fetch (guarded) -> parse + expand within a bounded window -> reconcile the
// subscription's imported Event rows by (subscription, UID, occurrence start).
// Local events (source_subscription_id = null) are never read or written here.
// See docs/architecture/CALENDAR_IMPORT.md.

import { MAX_SUBSCRIPTIONS_PER_FAMILY } from "@/lib/calendar-subscription-list";
import { checkRateLimit } from "@/lib/rate-limit-db";
import {
  type FetchLike,
} from "./fetch";
import { importWindow, STALE_AFTER_MS, CalendarSubscriptionSyncHeld, type SyncResult } from "./sync-values";
export { importWindow, STALE_AFTER_MS, IMPORT_WINDOW_PAST_DAYS, IMPORT_WINDOW_FUTURE_DAYS, CalendarSubscriptionSyncHeld, type SyncResult, type SubscriptionStatus } from "./sync-values";
export { MAX_SUBSCRIPTIONS_PER_FAMILY } from "@/lib/calendar-subscription-list";
export interface SyncOptions {
  db?: any;
  now?: Date;
  fetchImpl?: FetchLike;
  assertUrl?: (url: string) => Promise<void>;
  timeZone?: string;
  /** Original HTTP actor for manual refresh; never copied from a newer cookie. */
  actor?: CalendarSubscriptionActor;
}

export { toSubscriptionDto, type SubscriptionDto } from "./subscription-dto";

// Content-minimal logging: subscription id and a fixed error code only.

/**
 * Fetch, parse and reconcile one subscription. Returns null when the
 * subscription does not exist in `familyId` (callers answer 404).
 */
export async function syncSubscription(
  subscriptionId: string,
  familyId: string,
  options: SyncOptions = {},
): Promise<SyncResult | null> {
  const { syncD1CalendarSubscription } = await import("@/lib/cloudflare/calendar-sync");
  return syncD1CalendarSubscription(subscriptionId, familyId, options);
  // A bounded expansion is not a complete source of truth. Never reconcile
  // its prefix: unseen existing occurrences must not become deletion candidates.
}

// Coalesce only the same household and original actor context; background
// work must never lend its authority to a manual request.
const inFlight = new Map<string, Promise<SyncResult | null>>();

export function syncSubscriptionExclusive(
  subscriptionId: string,
  familyId: string,
  options: SyncOptions = {},
): Promise<SyncResult | null> {
  const key = JSON.stringify([familyId, subscriptionId, options.actor
    ? [options.actor.userId, options.actor.role, options.actor.generation] : null]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const run = syncSubscription(subscriptionId, familyId, options).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

/**
 * Refresh this family's subscriptions not fetched in the last 15 minutes.
 * Called fire-and-forget after the dashboard renders (no scheduler, per
 * AGENTS.md). A DB-backed rate-limit window per subscription acts as a lease
 * so many open dashboards/replicas do not stampede the provider.
 */
export async function refreshStaleSubscriptions(
  familyId: string,
  options: SyncOptions = {},
): Promise<number> {
  const now = options.now ?? new Date();
  let refreshed = 0;
  try {
    const stale: Array<{ id: string }> = await (await import("@/lib/cloudflare/calendar-stale")).readD1StaleCalendarSubscriptions(familyId, now, options.actor);
    for (const { id } of stale) {
      const lease = await checkRateLimit(
        `calsub-auto:${id}`,
        1,
        STALE_AFTER_MS,
      );
      if (!lease.allowed) continue;
      await syncSubscriptionExclusive(id, familyId, options);
      refreshed++;
    }
  } catch {
    console.warn("[calendar-import] background refresh failed", { familyId });
  }
  return refreshed;
}
