"use client";

import * as React from "react";
import { History, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { syncNotice, syncState } from "@/lib/board-sync";
import {
  formatRelativeTime,
  type RelativeTimeMessages,
} from "@/lib/relative-time";
import { useCoreTranslation } from "@/i18n/core";
import { syncStatusMessages, type SyncStatusMessage } from "@/i18n/sync-status";
import { PRODUCT_BRAND } from "@/lib/brand";

function useSyncCopy() {
  const { t } = useCoreTranslation();
  const msg = (
    key: SyncStatusMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, syncStatusMessages);
  const age: RelativeTimeMessages = {
    justNow: msg("justNow"),
    invalid: msg("invalid"),
    minutes: (count) => msg("minutes", { count }),
    hours: (count) => msg(count === 1 ? "hourOne" : "hourMany", { count }),
    yesterday: msg("yesterday"),
    days: (count) => msg("days", { count }),
  };
  return {
    msg,
    formatAge: (then: Date | string | number, now: Date | number) =>
      formatRelativeTime(then, now, age),
  };
}

/**
 * "Updated just now / 3 min ago" (#271). Plain text, not a live region: it
 * changes every minute and would otherwise be announced on every tick. Pair
 * it with SyncAnnouncer for the polite announcement of real changes.
 */
export function UpdatedLine({
  lastSyncAt,
  now,
  className,
  testId = "board-updated",
}: {
  lastSyncAt: number | null;
  now: number;
  className?: string;
  testId?: string;
}) {
  const { msg, formatAge } = useSyncCopy();
  if (lastSyncAt === null) return null;
  return (
    <p data-testid={testId} className={className}>
      {msg("updated", { age: formatAge(lastSyncAt, now) })}
    </p>
  );
}

/** Visually hidden polite live region; only changes when new data arrives. */
export function SyncAnnouncer({
  message,
  testId,
}: {
  message: string;
  testId?: string;
}) {
  return (
    <p className="sr-only" aria-live="polite" data-testid={testId}>
      {message}
    </p>
  );
}

/**
 * Offline or stale notice, in words, or nothing while fresh. `role="status"`
 * announces it once when it appears; its wording changes only when the
 * minute count does.
 *
 * `appBanner`: the app-wide OfflineBanner is shown on this page (everywhere
 * but fridge mode), so offline the notice drops "You're offline" and only
 * says how old the data is (one offline message per page, OFFLINE_SYNC.md).
 */
export function SyncNotice({
  lastSyncAt,
  now,
  online,
  what,
  className,
  canGoStale = true,
  appBanner = false,
}: {
  lastSyncAt: number | null;
  now: number;
  online: boolean;
  what: string;
  className?: string;
  /** False when there is no failed check to report (the calendar, or a board whose checks succeed): only offline is reported. */
  canGoStale?: boolean;
  /** True where the app-wide offline banner is on screen (not fridge mode). */
  appBanner?: boolean;
}) {
  const { msg, formatAge } = useSyncCopy();
  const surface =
    what === "board" || what === "calendar" || what === "list"
      ? msg(what)
      : what;
  const state = canGoStale
    ? syncState(lastSyncAt, now, online)
    : online
      ? "fresh"
      : "offline";
  const text = syncNotice(state, lastSyncAt, now, surface, {
    bannerSaysOffline: appBanner,
    formatAge,
    presentation: {
      offline: msg("offline"),
      detail: (age, surface) => msg("detail", { age, surface }),
      stale: (age, surface) =>
        msg("stale", { age, surface, brand: PRODUCT_BRAND.name }),
    },
  });
  if (!text) return null;
  // With the banner saying "offline", this is only about the data's age.
  const Icon = appBanner && state === "offline" ? History : WifiOff;
  return (
    <div
      role="status"
      data-testid="sync-notice"
      className={cn(
        "flex items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--surface-separator)] bg-[var(--surface-elevated)] px-4 py-3 text-[17px] text-label-primary",
        className,
      )}
    >
      <Icon
        className="mt-0.5 h-5 w-5 shrink-0 text-label-secondary"
        aria-hidden="true"
      />
      <span>{text}</span>
    </div>
  );
}

/**
 * A clock that re-renders its caller every `tickMs` (relative times, idle).
 * Null on the server and until mounted, then read at mount and every tick.
 * Each caller has its own clock, so ticks are not shared between screens.
 */
export function useNow(tickMs: number): number | null {
  const [clock] = React.useState(createClock);
  const subscribe = React.useCallback(
    (onTick: () => void) => clock.start(tickMs, onTick),
    [clock, tickMs],
  );
  return React.useSyncExternalStore(subscribe, clock.read, () => null);
}

/** One caller's clock: read at start (mount) and on every tick. */
function createClock() {
  let now: number | null = null;
  return {
    read: () => now,
    start(tickMs: number, onTick: () => void): () => void {
      now = Date.now();
      const timer = window.setInterval(() => {
        now = Date.now();
        onTick();
      }, tickMs);
      onTick();
      return () => window.clearInterval(timer);
    },
  };
}
