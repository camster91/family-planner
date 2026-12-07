"use client";
import * as React from "react";
import { CalendarReadHeld, useCalendarReadScope } from "@/components/calendar/CalendarReadScope";
import type { CalendarReadOwner } from "@/lib/calendar-read-owner";
import { EventNotificationFocus } from "@/components/calendar/EventNotificationFocus";
import type { EventNotificationFocus as Focus } from "@/lib/event-notification-focus";
import { useCoreTranslation } from "@/i18n/core";
import {
  calendarPageMessages,
  type CalendarPageMessage,
  type CalendarPageError,
} from "@/i18n/calendar-page";
import { Sparkles, Undo2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { CaptureSheet } from "@/components/capture/CaptureSheet";
import { useFeatures } from "@/components/providers/features-provider";
import { isFeatureEnabled } from "@/lib/feature-flags";
import type { ImportCommitResult } from "@/lib/event-import-contract";
import { IMPORT_UNDO_WINDOW_MS } from "@/lib/event-import-contract";
import { CalendarPlanner } from "./CalendarPlanner";
import type { PlanningView } from "@/lib/calendar-planning/view";
import type { PersonOption } from "@/lib/person-display";

const LazyImportEventsDialog = React.lazy(() =>
  import("./ImportEventsDialog").then(({ ImportEventsDialog }) => ({
    default: ImportEventsDialog,
  })),
);
interface CalendarPageClientProps {
  events: unknown[];
  captureRequested?: boolean;
  canCreateEvents?: boolean;
  initialOwner?: CalendarReadOwner;
  notificationFocus?: { target: Focus | null };
  focusStart?: string;
  currentMonth: number;
  currentYear: number;
  initialDate?: string;
  initialView?: PlanningView;
  importEnabled?: boolean;
  canEditEvents?: boolean;
  calendarSyncAvailable?: boolean;
  monthFromUrl?: boolean;
  /** Household people for the person filter; empty when people on events is off. */
  people?: PersonOption[];
}
/** Legacy month URLs remain valid; do not change this exported contract. */
export function calendarMonthHref(year: number, month: number): string {
  return `/dashboard/calendar?year=${year}&month=${month}`;
}
export default function CalendarPageClient({
  events,
  captureRequested = false,
  canCreateEvents = false,
  initialOwner,
  notificationFocus,
  focusStart,
  currentMonth,
  currentYear,
  initialDate,
  initialView,
  importEnabled = false,
  canEditEvents = false,
  calendarSyncAvailable = false,
  monthFromUrl = true,
  people,
}: CalendarPageClientProps) {
  const { t } = useCoreTranslation();
  const msg = (
    key: CalendarPageMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, calendarPageMessages);
  const router = useRouter();
  // Photo import is part of the Assistant feature (simple mode keeps it off);
  // /api/capture refuses it too.
  const { features } = useFeatures();
  const photoImportOn = isFeatureEnabled(features, "assistant");
  const readScope = useCalendarReadScope(initialOwner);
  const [importOpen, setImportOpen] = React.useState(false);
  const [refreshKey, setRefreshKey] = React.useState(0);
  const [imported, setImported] = React.useState<{
    result: ImportCommitResult;
    at: number;
  } | null>(null);
  const refresh = () => {
    if (readScope.held) return;
    setRefreshKey((n) => n + 1);
    router.refresh();
  };
  const onImported = (result: ImportCommitResult) => {
    if (readScope.held) return;
    setImportOpen(false);
    setImported({ result, at: Date.now() });
    refresh();
  };
  if (readScope.held) return <CalendarReadHeld />;
  return (
    <div>
      {notificationFocus && <EventNotificationFocus target={notificationFocus.target} />}
      <CalendarPlanner
        readScope={readScope}
        initialDate={
          initialDate ||
          `${currentYear}-${String(currentMonth).padStart(2, "0")}-01`
        }
        focusStart={focusStart}
        initialView={initialView}
        chooseLocalToday={!monthFromUrl}
        canEditEvents={canEditEvents}
        calendarSyncAvailable={calendarSyncAvailable}
        people={people}
        refreshKey={`${refreshKey}:${JSON.stringify(events)}`}
        headerAction={
          photoImportOn ? (
            <CaptureSheet onSaved={refresh} requested={captureRequested} canCreateManually={canCreateEvents} />
          ) : undefined
        }
      />
      {importEnabled && (
        <div className="px-4 mb-5">
          <button
            type="button"
            className="btn-tinted min-h-[44px]"
            onClick={() => setImportOpen(true)}
          >
            <Sparkles className="w-4 h-4" aria-hidden="true" />
            {msg("import")}
          </button>
        </div>
      )}
      {importOpen && (
        <React.Suspense
          fallback={
            <p
              role="status"
              className="px-4 text-footnote text-label-secondary"
            >
              {t("common.loading")}
            </p>
          }
        >
          <LazyImportEventsDialog
            onClose={() => setImportOpen(false)}
            onDone={onImported}
          />
        </React.Suspense>
      )}
      {imported && (
        <ImportUndoToast
          key={imported.at}
          result={imported.result}
          addedAt={imported.at}
          onDismiss={() => setImported(null)}
          onUndone={refresh}
        />
      )}
    </div>
  );
}

export function SourceBadge({
  name,
  color,
}: {
  name: string;
  color: string | null;
}) {
  const { t } = useCoreTranslation();
  const msg = (
    key: CalendarPageMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, calendarPageMessages);
  return (
    <span
      className="inline-flex max-w-[12rem] items-center gap-1.5 rounded-full bg-[var(--surface-fill)] px-2 py-0.5 text-caption-1 text-label-secondary"
      title={msg("sourceTitle", { source: name })}
    >
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: color ?? "var(--label-tertiary, #8e8e93)" }}
      />
      <span className="truncate">{msg("source", { source: name })}</span>
    </span>
  );
}

/**
 * "Added N events" with Undo (#270). Undo sends the import's signed undo token
 * (POST /api/calendar/import-suggestions/undo verifies it is this person's
 * import and at most 10 minutes old, then removes exactly those events), so it
 * is offered only while that window is open.
 */
export function ImportUndoToast({
  result,
  addedAt,
  onDismiss,
  onUndone,
}: {
  result: ImportCommitResult;
  /** When the page received the result; Undo closes at the earlier of this + 10 min and the server's expiry. */
  addedAt: number;
  onDismiss: () => void;
  onUndone: () => void;
}) {
  const { t } = useCoreTranslation();
  const msg = (
    key: CalendarPageMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, calendarPageMessages);
  const [state, setState] = React.useState<
    | { kind: "added" }
    | { kind: "undoing" }
    | { kind: "undone"; count: number }
    | { kind: "error"; message: CalendarPageError }
  >({ kind: "added" });
  const closesAt = Math.min(
    addedAt + IMPORT_UNDO_WINDOW_MS,
    Date.parse(result.undoExpiresAt) || addedAt + IMPORT_UNDO_WINDOW_MS,
  );
  const [undoOpen, setUndoOpen] = React.useState(() => Date.now() < closesAt);

  React.useEffect(() => {
    const remaining = closesAt - Date.now();
    if (remaining <= 0) return;
    const t = setTimeout(() => setUndoOpen(false), remaining);
    return () => clearTimeout(t);
  }, [closesAt]);

  const undo = async () => {
    setState({ kind: "undoing" });
    try {
      const res = await fetch("/api/calendar/import-suggestions/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: result.undoToken }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        setState({
          kind: "undone",
          count: typeof body?.removedCount === "number" ? body.removedCount : 0,
        });
        setUndoOpen(false);
        onUndone();
        return;
      }
      if (res.status === 409 || res.status === 403) setUndoOpen(false);
      setState({
        kind: "error",
        message:
          typeof body?.error?.message === "string"
            ? { raw: body.error.message }
            : { key: "undoFailed" },
      });
    } catch {
      setState({
        kind: "error",
        message: { key: "undoConnection" },
      });
    }
  };

  const n = result.count;
  const title =
    state.kind === "undone"
      ? msg(state.count === 1 ? "removedOne" : "removedMany", {
          count: state.count,
        })
      : msg(n === 1 ? "addedOne" : "addedMany", { count: n });

  return (
    <div
      className="fixed inset-x-4 bottom-24 z-40 mx-auto max-w-md sm:bottom-6"
      data-testid="import-toast"
    >
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-2xl border border-[var(--surface-separator)] bg-[var(--surface-elevated)] p-3 shadow-lg"
      >
        <div className="flex-1 min-w-0">
          <p className="text-subhead font-semibold text-label-primary break-words">
            {title}
          </p>
          {state.kind === "error" && (
            <p className="text-footnote text-[var(--danger-text)] break-words">
              {"raw" in state.message
                ? state.message.raw
                : msg(state.message.key)}
            </p>
          )}
        </div>
        {undoOpen &&
          (state.kind === "added" ||
            state.kind === "undoing" ||
            state.kind === "error") && (
            <button
              type="button"
              onClick={undo}
              disabled={state.kind === "undoing"}
              className="min-h-[44px] min-w-[44px] px-3 inline-flex items-center gap-1 rounded-lg text-subhead font-semibold text-[var(--accent)] active:bg-[var(--surface-fill)]"
            >
              <Undo2 className="w-4 h-4" aria-hidden="true" />
              {msg("undo")}
            </button>
          )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label={msg("dismiss")}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:bg-[var(--surface-fill)]"
        >
          <X className="w-4 h-4 text-label-tertiary" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
