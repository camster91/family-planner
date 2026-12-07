"use client";

/**
 * "A connected calendar is not syncing" (calendar sync health). Parents only:
 * pages render it only for a parent, and the data comes from
 * GET /api/calendar/connections, which answers 403 to teens and children and
 * 404 while calendar sync is off. Either way the banner renders nothing.
 *
 * The server decides health (src/lib/calendar-sync/health.ts); this only
 * shows the connections it marks needs_reconnect / failing / stale, with one
 * action: reconnecting happens in Settings → Connected calendars (only the
 * member who connected a calendar can reconnect it).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { useCoreTranslation } from "@/i18n/core";
import {
  calendarSyncHealthMessages,
  type CalendarSyncHealthMessage,
} from "@/i18n/calendar-sync-health";

export const SYNC_SETTINGS_HREF = "/dashboard/settings#calendar-sync";

export interface SyncIssue {
  id: string;
  provider: string;
  provider_label: string;
  health: "needs_reconnect" | "failing" | "stale";
  is_mine: boolean;
  owner: { name: string };
}

const ALERTING = new Set(["needs_reconnect", "failing", "stale"]);

/** Keep only well-formed connections the server marked as not syncing. */
export function syncIssues(value: unknown): SyncIssue[] {
  if (!Array.isArray(value)) return [];
  return value.filter((c): c is SyncIssue => {
    if (!c || typeof c !== "object") return false;
    const row = c as Partial<SyncIssue>;
    return (
      typeof row.id === "string" &&
      typeof row.provider === "string" &&
      typeof row.provider_label === "string" &&
      typeof row.health === "string" &&
      ALERTING.has(row.health) &&
      typeof row.is_mine === "boolean" &&
      typeof row.owner?.name === "string"
    );
  });
}

export function useSyncHealthCopy() {
  const { t } = useCoreTranslation();
  return (key: CalendarSyncHealthMessage, params?: Record<string, string | number>) =>
    t(key, params, calendarSyncHealthMessages);
}

/** One sentence per connection that needs attention. */
export function SyncIssueText({ issue }: { issue: SyncIssue }) {
  const copy = useSyncHealthCopy();
  const provider = issue.provider_label;
  if (issue.health === "needs_reconnect")
    return (
      <>
        {issue.is_mine
          ? copy("reconnectMine", { provider })
          : copy("reconnectOther", { provider, name: issue.owner.name })}
      </>
    );
  return <>{copy(issue.health, { provider })}</>;
}

export function SyncHealthNotice({
  issues,
  action,
}: {
  issues: SyncIssue[];
  /** The button or link under the text. */
  action?: React.ReactNode;
}) {
  const copy = useSyncHealthCopy();
  if (issues.length === 0) return null;
  return (
    <section
      data-testid="calendar-sync-health"
      aria-labelledby="calendar-sync-health-title"
      className="rounded-lg border border-[var(--danger-tint)] bg-[var(--danger-tint)] p-3 text-sm text-foreground"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-danger-text"
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1">
          <p id="calendar-sync-health-title" className="font-semibold">
            {issues.length === 1
              ? copy("title")
              : copy("titleMany", { count: issues.length })}
          </p>
          <ul className="space-y-1">
            {issues.map((issue) => (
              <li key={issue.id} className="break-words">
                <SyncIssueText issue={issue} />
              </li>
            ))}
          </ul>
          {action}
        </div>
      </div>
    </section>
  );
}

export default function CalendarSyncHealthBanner({
  className,
}: {
  className?: string;
}) {
  const copy = useSyncHealthCopy();
  const [issues, setIssues] = useState<SyncIssue[]>([]);

  useEffect(() => {
    let live = true;
    fetch("/api/calendar/connections", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (live) setIssues(syncIssues(body?.connections));
      })
      // A failed check is not a sync problem: show nothing.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (issues.length === 0) return null;
  const canReconnect = issues.some(
    (i) => i.health === "needs_reconnect" && i.is_mine,
  );
  return (
    <div className={className}>
      <SyncHealthNotice
        issues={issues}
        action={
          <Link
            href={SYNC_SETTINGS_HREF}
            className="mt-2 inline-flex min-h-[44px] items-center rounded-lg border border-input bg-background px-3 font-medium text-foreground hover:bg-muted"
          >
            {copy(canReconnect ? "reconnect" : "openSettings")}
          </Link>
        }
      />
    </div>
  );
}
