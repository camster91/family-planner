"use client";

import { formatDateTime } from "@/lib/date-time-format";
import Link from "next/link";
import { notificationDestination } from "@/lib/notification-destination";
import { useState, useEffect, useCallback, useRef } from "react";
import { Bell, Check, Trash2, Clock, AlertCircle, MoreHorizontal } from "lucide-react";
import { Glyph } from "@/components/ui/glyph";
import { InsetList } from "@/components/ui/list-row";
import { EmptyState } from "@/components/ui/empty-state";
import { MOTION } from "@/lib/brand-illustrations";
import { useToast, useUndoToast, UNDO_TOAST_MS } from "@/components/ui/toast";
import { requestOwnedJson } from "@/lib/owned-request-http";
import { cn } from "@/lib/utils";
import { useSupportingText } from "@/i18n/supporting-ui";
import { announceNotificationsChanged, readNotificationPage, NotificationPageError, type NotificationItem } from "@/lib/notification-read-client";
import { useDisplayLocale } from "@/components/ui/use-display-locale";

const GLYPH_COLORS: Record<
  string,
  | "chore"
  | "calendar"
  | "lists"
  | "budget"
  | "messages"
  | "family"
  | "rewards"
  | "projects"
  | "meals"
  | "gray"
> = {
  chore: "chore",
  event: "calendar",
  message: "messages",
  reward: "rewards",
  system: "gray",
  list: "lists",
};

/**
 * The server has no way to bring a deleted notification back, so Delete is
 * held back on this device while the Undo toast is up and only sent after it.
 * A little slack past the toast's own timer; leaving the page sends it at once.
 */
const DELETE_DELAY_MS = UNDO_TOAST_MS + 1000;

function byNewest(a: NotificationItem, b: NotificationItem) {
  return b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id);
}

function sendDelete(notificationId: string, keepalive = false) {
  return fetch("/api/notifications", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notificationId }),
    keepalive,
  });
}

/** Foreground only: page-exit keepalive dispatch retains its separate lifecycle. */
async function writeNotification(path: string, init: RequestInit) {
  const result = await requestOwnedJson(path, init, 32 * 1024);
  if (result.kind === "unknown") throw new Error("Notification outcome unknown");
  return result;
}
function succeeded(body: unknown): body is Record<string, unknown> {
  return Boolean(body && typeof body === "object" && "success" in body && body.success === true);
}

export default function NotificationsPage() {
  const text = useSupportingText();
  const displayLocale = useDisplayLocale();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pagingSupported, setPagingSupported] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const olderLock = useRef(false);
  const olderTrigger = useRef<HTMLButtonElement>(null);
  const pageStatus = useRef<HTMLParagraphElement>(null);
  const restoreOlderFocus = useRef(false);
  const cursorRef = useRef<string | null>(null);
  const seenCursors = useRef(new Set<string>());
  const [filter, setFilter] = useState<"all" | "unread" | "snoozed">("all");
  const [now, setNow] = useState(() => Date.now());
  const [snoozePending, setSnoozePending] = useState<string | null>(null);
  const snoozeLock = useRef(false);
  const deleting = useRef(new Set<string>());
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [writeHold, setWriteHold] = useState(false);
  const writeHoldRef = useRef(false);
  const loadSequence = useRef(0);
  const writeEpoch = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const pageLive = useRef(false);
  const activeWrites = useRef(new Set<AbortController>());
  useEffect(() => {
    pageLive.current = true;
    const writes = activeWrites.current;
    return () => {
      pageLive.current = false;
      // Abort only retires this foreground UI; the server may have committed.
      for (const controller of writes) controller.abort();
      writes.clear();
    };
  }, []);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 30_000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const { addToast } = useToast();
  const showUndo = useUndoToast();
  // Deletes waiting out the Undo window: id -> timer and the row to restore.
  const pending = useRef(
    new Map<
      string,
      { timer: ReturnType<typeof setTimeout>; item: NotificationItem }
    >(),
  );

  const failed = useCallback(
    async (title: string, body?: unknown) => {
      if (!pageLive.current) return;
      addToast({
        type: "error",
        title,
        message: body && typeof body === "object" && "error" in body && typeof body.error === "string" && body.error.trim()
          ? body.error : text("notificationWriteUncertain"),
      });
    },
    [addToast, text],
  );

  const holdWrites = useCallback(() => {
    if (!pageLive.current) return;
    writeHoldRef.current = true;
    setWriteHold(true);
  }, []);

  // Claims a fresh first-page read, or returns null while a write is in flight.
  const beginFirstPage = useCallback(() => {
    if (snoozeLock.current || pending.current.size || deleting.current.size) return null;
    const sequence = ++loadSequence.current;
    const observedWriteEpoch = writeEpoch.current;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    olderLock.current = false;
    restoreOlderFocus.current = false;
    cursorRef.current = null;
    seenCursors.current.clear();
    return { sequence, observedWriteEpoch, controller };
  }, []);

  // The caller shows the loading state; the page opens already loading.
  const readFirstPage = useCallback((
    sequence: number,
    observedWriteEpoch: number,
    controller: AbortController,
  ) =>
    readNotificationPage("/api/notifications?includeSnoozed=true&limit=50", text("invalidNotifications"), controller.signal)
      .then((page) => {
        if (sequence !== loadSequence.current) return;
        if (observedWriteEpoch !== writeEpoch.current || snoozeLock.current || pending.current.size || deleting.current.size)
          throw new NotificationPageError(text("notificationReadChanged"));
        setNotifications(page.notifications);
        writeHoldRef.current = false;
        setWriteHold(false);
        cursorRef.current = page.nextCursor;
        setNextCursor(page.nextCursor);
        setPagingSupported(page.pagingSupported);
      })
      .catch((cause: unknown) => {
        if (sequence === loadSequence.current)
          setLoadError(cause instanceof NotificationPageError ? cause.message : text("offline"));
      })
      .finally(() => {
        if (activeRead.current === controller) activeRead.current = null;
        if (sequence === loadSequence.current) setLoading(false);
      }), [text]);

  const loadNotifications = () => {
    const read = beginFirstPage();
    if (!read) return;
    setLoadingOlder(false);
    setOlderError(null);
    setNextCursor(null);
    setPagingSupported(null);
    setLoading(true);
    setLoadError(null);
    return readFirstPage(read.sequence, read.observedWriteEpoch, read.controller);
  };

  const loadOlder = async () => {
    const cursor = cursorRef.current;
    if (writeHoldRef.current || loading || olderLock.current || snoozeLock.current || pending.current.size || deleting.current.size || !cursor) return;
    olderLock.current = true;
    const controller = new AbortController();
    activeRead.current = controller;
    restoreOlderFocus.current = document.activeElement === olderTrigger.current;
    const sequence = loadSequence.current;
    const observedWriteEpoch = writeEpoch.current;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const query = new URLSearchParams({ includeSnoozed: "true", limit: "50", cursor });
      const page = await readNotificationPage(`/api/notifications?${query}`, text("invalidNotifications"), controller.signal);
      if (sequence !== loadSequence.current || cursorRef.current !== cursor) return;
      if (observedWriteEpoch !== writeEpoch.current || snoozeLock.current || pending.current.size || deleting.current.size)
        throw new NotificationPageError(text("notificationReadChanged"));
      if (!page.pagingSupported) throw new NotificationPageError(text("pagingUnavailable"));
      if (page.nextCursor && (page.nextCursor === cursor || seenCursors.current.has(page.nextCursor)))
        throw new NotificationPageError(text("invalidNotifications"));
      seenCursors.current.add(cursor);
      setNotifications(current => {
        // Retain newer local read/snooze/Undo state when a row overlaps pages.
        const ids = new Set(current.map(row => row.id));
        return [...current, ...page.notifications.filter(row => !ids.has(row.id) && !pending.current.has(row.id))].sort(byNewest);
      });
      cursorRef.current = page.nextCursor;
      setNextCursor(page.nextCursor);
    } catch (cause) {
      if (sequence === loadSequence.current)
        setOlderError(cause instanceof NotificationPageError ? cause.message : text("offline"));
    } finally {
      if (activeRead.current === controller) activeRead.current = null;
      if (sequence === loadSequence.current) {
        olderLock.current = false;
        setLoadingOlder(false);
      }
    }
  };

  useEffect(() => {
    if (loadingOlder || !restoreOlderFocus.current) return;
    restoreOlderFocus.current = false;
    // A person who moved to another control during the read keeps that focus.
    if (document.activeElement !== document.body && document.activeElement !== olderTrigger.current) return;
    (nextCursor ? olderTrigger.current : pageStatus.current)?.focus({ preventScroll: true });
  }, [loadingOlder, nextCursor, olderError]);

  useEffect(() => {
    const read = beginFirstPage();
    if (read) void readFirstPage(read.sequence, read.observedWriteEpoch, read.controller);
    return () => {
      loadSequence.current += 1;
      activeRead.current?.abort();
      activeRead.current = null;
    };
  }, [beginFirstPage, readFirstPage]);

  // Leaving the page: send any delete still waiting on its Undo window. That
  // covers in-app navigation (unmount) and also a reload, tab close or the app
  // going to the background (`pagehide` / hidden), where no unmount runs and
  // the timer would otherwise be lost. `keepalive` lets the request outlive
  // the page.
  useEffect(() => {
    const waiting = pending.current;
    const flush = () => {
      waiting.forEach(({ timer }, id) => {
        clearTimeout(timer);
        sendDelete(id, true).catch(() => undefined);
      });
      if (waiting.size) writeEpoch.current++;
      waiting.clear();
      if (pageLive.current) setDeleteBusy(deleting.current.size > 0);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  const handleMarkAsRead = useCallback(
    async (notificationId: string) => {
      if (!pageLive.current || writeHoldRef.current || snoozeLock.current) return;
      const controller = new AbortController();
      activeWrites.current.add(controller);
      snoozeLock.current = true;
      writeEpoch.current++;
      setSnoozePending(notificationId);
      try {
        const result = await writeNotification("/api/notifications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notificationId }),
          signal: controller.signal,
        });
        if (!pageLive.current || controller.signal.aborted) return;
        if (!result.response.ok) {
          if (result.response.status >= 500) holdWrites();
          await failed(text("markFailed"), result.body);
          return;
        }
        if (!succeeded(result.body)) { holdWrites(); await failed(text("markFailed")); return; }
        setNotifications((prev) =>
          prev.map((n) => (n.id === notificationId ? { ...n, read: true } : n)),
        );
        announceNotificationsChanged();
      } catch {
        if (!controller.signal.aborted) { holdWrites(); await failed(text("markFailed")); }
      } finally {
        activeWrites.current.delete(controller);
        writeEpoch.current++;
        snoozeLock.current = false;
        if (pageLive.current && !controller.signal.aborted) setSnoozePending(null);
      }
    },
    [failed, holdWrites, text],
  );

  const restore = useCallback((item: NotificationItem) => {
    setNotifications((prev) =>
      prev.some((n) => n.id === item.id)
        ? prev
        : [...prev, item].sort(byNewest),
    );
  }, []);

  const commitDelete = useCallback(
    async (item: NotificationItem) => {
      if (!pageLive.current) return;
      const controller = new AbortController();
      activeWrites.current.add(controller);
      pending.current.delete(item.id);
      deleting.current.add(item.id);
      setDeleteBusy(true);
      try {
        const result = await writeNotification("/api/notifications", {
          method: "DELETE", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notificationId: item.id }),
          signal: controller.signal,
        });
        if (!pageLive.current || controller.signal.aborted) return;
        if (!result.response.ok || !succeeded(result.body)) {
          if (result.response.status >= 500 || result.response.ok) holdWrites();
          restore(item);
          await failed(text("deleteFailed"), result.body);
        } else {
          announceNotificationsChanged();
        }
      } catch {
        if (pageLive.current && !controller.signal.aborted) {
          holdWrites();
          restore(item);
          await failed(text("deleteFailed"));
        }
      } finally {
        activeWrites.current.delete(controller);
        writeEpoch.current++;
        deleting.current.delete(item.id);
        if (pageLive.current && !controller.signal.aborted)
          setDeleteBusy(pending.current.size > 0 || deleting.current.size > 0);
      }
    },
    [failed, holdWrites, restore, text],
  );

  const handleDelete = useCallback(
    (item: NotificationItem) => {
      if (!pageLive.current || writeHoldRef.current || snoozeLock.current || pending.current.has(item.id) || deleting.current.has(item.id)) return;
      writeEpoch.current++;
      setNotifications((prev) => prev.filter((n) => n.id !== item.id));
      const timer = setTimeout(() => void commitDelete(item), DELETE_DELAY_MS);
      pending.current.set(item.id, { timer, item });
      setDeleteBusy(true);
      showUndo({
        title: text("deleted"),
        onUndo: () => {
          if (!pageLive.current) return;
          const waiting = pending.current.get(item.id);
          if (!waiting) {
            addToast({
              type: "info",
              title: text("alreadyDeleted"),
              message: text("undoExpired"),
            });
            return;
          }
          clearTimeout(waiting.timer);
          writeEpoch.current++;
          pending.current.delete(item.id);
          setDeleteBusy(pending.current.size > 0 || deleting.current.size > 0);
          restore(item);
        },
      });
    },
    [addToast, commitDelete, restore, showUndo, text],
  );

  const handleSnooze = async (
    notification: NotificationItem,
    minutes: number | null,
  ) => {
    if (!pageLive.current || writeHoldRef.current || snoozeLock.current) return;
    const controller = new AbortController();
    activeWrites.current.add(controller);
    snoozeLock.current = true;
    writeEpoch.current++;
    setSnoozePending(notification.id);
    try {
      const result = await writeNotification("/api/notifications/snooze", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notificationId: notification.id, minutes }),
        signal: controller.signal,
      });
      if (!pageLive.current || controller.signal.aborted) return;
      if (!result.response.ok) {
        if (result.response.status >= 500) holdWrites();
        await failed(text("snoozeFailed"), result.body);
        return;
      }
      const body = result.body;
      if (
        !succeeded(body) ||
        !("snoozed_until" in body) ||
        (body.snoozed_until !== null &&
          (typeof body.snoozed_until !== "string" ||
            !Number.isFinite(Date.parse(body.snoozed_until))))
      ) {
        holdWrites();
        await failed(text("snoozeFailed"));
        return;
      }
      const snoozedUntil = body.snoozed_until as string | null;
      setNotifications((prev) =>
        prev.map((n) =>
          n.id === notification.id
            ? { ...n, snoozed_until: snoozedUntil, read: false }
            : n,
        ),
      );
      announceNotificationsChanged();
      setNow(Date.now());
      addToast({
        type: "success",
        title: minutes === null ? text("restored") : text("snoozeDone"),
      });
    } catch {
      if (!controller.signal.aborted) { holdWrites(); await failed(text("snoozeFailed")); }
    } finally {
      activeWrites.current.delete(controller);
      writeEpoch.current++;
      snoozeLock.current = false;
      if (pageLive.current && !controller.signal.aborted) setSnoozePending(null);
    }
  };
  const isSnoozed = (n: NotificationItem) =>
    Boolean(n.snoozed_until && Date.parse(n.snoozed_until) > now);
  const active = notifications.filter((n) => !isSnoozed(n));
  const snoozed = notifications.filter(isSnoozed);
  const filteredNotifications =
    filter === "snoozed"
      ? snoozed
      : filter === "unread"
        ? active.filter((n) => !n.read)
        : active;
  const unreadCount = active.filter((n) => !n.read).length;
  const partial = pagingSupported !== true || nextCursor !== null;

  const getNotificationIcon = (type: string) => {
    const iconMap: Record<string, string> = {
      chore: "chore",
      event: "calendar",
      message: "messages",
      reward: "rewards",
      system: "bell",
    };
    const key = iconMap[type] || "bell";
    const icons: Record<string, React.ReactNode> = {
      chore: <span className="text-sm">✓</span>,
      calendar: <span className="text-sm">📅</span>,
      messages: <span className="text-sm">💬</span>,
      rewards: <span className="text-sm">🎁</span>,
      bell: <Bell className="w-4 h-4" />,
    };
    return icons[key] || <Bell className="w-4 h-4" />;
  };

  return (
    <div>
      {/* Header */}
      {/* No decorative bell beside the title: where other pages put their "+"
          button it looked tappable and did nothing. */}
      <div className="px-4 pt-2 pb-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-large-title text-label-primary">
              {text("notifications")}
            </h1>
            <p className="text-subhead text-label-secondary mt-0.5">
              {loadError
                ? " "
                : unreadCount > 0
                  ? text(partial ? "unreadShownCount" : "unreadCount", { count: unreadCount })
                  : loading
                    ? " "
                    : text(partial ? "loadedNotifications" : "caughtUp")}
            </p>
          </div>
          <button
            type="button"
            className="btn-tinted min-h-[44px]"
            disabled={loading || loadingOlder || snoozePending !== null || deleteBusy}
            onClick={() => {
              // Ref guards also cover a second click before React renders busy state.
              if (snoozeLock.current || pending.current.size || deleting.current.size || olderLock.current) return;
              void loadNotifications();
            }}
          >{text("refreshNotifications")}</button>
        </div>
      </div>

      {/* Filter tabs */}
      <div className="flex flex-wrap gap-2 px-4 mb-4">
        {(["all", "unread", "snoozed"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={cn(
              "min-h-[44px] px-4 rounded-full text-subhead font-medium transition-colors",
              filter === f
                ? "bg-[var(--accent-fill)] text-white"
                : "bg-surface-fill text-label-secondary hover:bg-surface-fill-secondary",
            )}
          >
            {f === "all"
              ? `${text("all")} (${active.length})`
              : f === "unread"
                ? `${text("unread")} (${unreadCount})`
                : `${text("snoozed")} (${snoozed.length})`}
          </button>
        ))}
      </div>

      {writeHold && (
        <p role="alert" className="mx-4 mb-4 rounded-xl bg-surface-fill p-4 text-subhead text-label-primary">
          {text("notificationRecoveryHold")}
        </p>
      )}

      {/* Notification list */}
      <div className="px-4">
        {loading ? (
          <div className="text-center py-12">
            <div className="text-subhead text-label-secondary">
              {text("loading")}
            </div>
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="card-apple p-5 flex flex-col items-start gap-3"
          >
            <div className="flex items-center gap-2">
              <AlertCircle
                className="w-5 h-5 text-[var(--danger-text)]"
                aria-hidden="true"
              />
              <p className="text-headline text-label-primary">
                {text("loadFailed")}
              </p>
            </div>
            <p className="text-subhead text-label-secondary">{loadError}</p>
            <button
              type="button"
              onClick={() => loadNotifications()}
              className="btn-tinted min-h-[44px]"
            >
              {text("retry")}
            </button>
          </div>
        ) : filteredNotifications.length === 0 ? (
          <EmptyState
            icon={Bell}
            glyphColor="family"
            motion={MOTION.moon}
            title={
              partial ? text("noMatchingLoaded") : filter === "snoozed"
                ? text("noSnoozed")
                : filter === "unread"
                  ? text("noUnread")
                  : text("noNotifications")
            }
            description={
              partial ? text("loadedScope") : filter === "snoozed"
                ? text("snoozeHelp")
                : filter === "unread"
                  ? text("caughtUpHelp")
                  : text("notificationsHelp")
            }
          />
        ) : (
          <InsetList>
            <ul>
              {filteredNotifications.map((notification) => (
                <li
                  key={notification.id}
                  data-testid="notification-row"
                  className={cn(
                    "flex flex-wrap items-center gap-3 px-4 py-3 border-l-4",
                    notification.read
                      ? "border-l-transparent"
                      : "border-l-chore bg-surface-fill",
                  )}
                >
                  <Glyph
                    color={GLYPH_COLORS[notification.type] || "gray"}
                    size="sm"
                  >
                    {getNotificationIcon(notification.type)}
                  </Glyph>
                  <div className="flex-1 min-w-0 basis-[200px]">
                    <div
                      className={cn(
                        "text-body text-label-primary [overflow-wrap:anywhere]",
                        !notification.read && "font-semibold",
                      )}
                    >
                      {!notification.read && (
                        <span className="sr-only">{text("unreadPrefix")}</span>
                      )}
                      {notification.title}
                    </div>
                    {notification.message && (
                      <div className="text-footnote text-label-secondary [overflow-wrap:anywhere]">
                        {notification.message}
                      </div>
                    )}
                    <div className="flex items-center gap-1 mt-0.5">
                      <Clock
                        className="w-3 h-3 text-label-tertiary"
                        aria-hidden="true"
                      />
                      <span className="text-caption-1 text-label-tertiary">
                        {new Date(notification.created_at).toLocaleDateString(
                          displayLocale,
                          { month: "short", day: "numeric", year: "numeric" },
                        )}
                      </span>
                    </div>
                  </div>
                  {notificationDestination(notification.action_url) && (
                    <Link
                      href={notificationDestination(notification.action_url)!}
                      className="btn-tinted min-h-[44px] inline-flex items-center"
                      aria-label={text("openNotificationLabel", { title: notification.title })}
                    >
                      {text("openNotification")}
                    </Link>
                  )}
                  {isSnoozed(notification) && (
                    <p className="w-full text-caption-1 text-label-secondary">
                      {text("returns", {
                        date: formatDateTime(
                          notification.snoozed_until!,
                          displayLocale,
                        ),
                      })}
                    </p>
                  )}
                  {!isSnoozed(notification) && !notification.read && (
                    <button
                      type="button"
                      disabled={writeHold || snoozePending !== null}
                      onClick={() => handleMarkAsRead(notification.id)}
                      data-testid="notification-mark-read"
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-full bg-surface-fill-secondary px-3 text-subhead font-medium text-[var(--accent-text)] hover:bg-surface-fill shrink-0 disabled:opacity-50"
                      aria-label={text("markLabel", {
                        title: notification.title,
                      })}
                    >
                      <Check className="w-4 h-4" aria-hidden="true" />
                      {/* Always labelled: a bare tick was easy to miss. */}
                      <span>{text("markRead")}</span>
                    </button>
                  )}
                  <details
                    className="max-w-full"
                    onKeyDown={(event) => {
                      if (event.key !== "Escape") return;
                      event.stopPropagation();
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary")?.focus();
                    }}
                  >
                    {/* Overflow menu: snooze, show now and delete. */}
                    <summary aria-label={text("notificationOptionsLabel", { title: notification.title })}
                      data-testid="notification-overflow"
                      className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer list-none items-center justify-center rounded-full text-label-secondary hover:bg-surface-fill-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] [&::-webkit-details-marker]:hidden">
                      <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
                      <span className="sr-only">{text("notificationOptions")}</span>
                    </summary>
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--surface-separator)] p-2">
                  {isSnoozed(notification) ? (
                    <button
                      type="button"
                      disabled={writeHold || snoozePending !== null}
                      onClick={() => handleSnooze(notification, null)}
                      className="btn-tinted min-h-[44px] disabled:opacity-50"
                      aria-label={text("showLabel", {
                        title: notification.title,
                      })}
                    >
                      {text("showNow")}
                    </button>
                  ) : (
                    <label className="inline-flex items-center gap-1 text-subhead text-label-secondary">
                      <Clock className="h-4 w-4" aria-hidden="true" />
                      <select
                        aria-label={text("snoozeLabel", {
                          title: notification.title,
                        })}
                        value=""
                        disabled={writeHold || snoozePending !== null}
                        onChange={(e) => {
                          if (e.target.value)
                            void handleSnooze(
                              notification,
                              Number(e.target.value),
                            );
                        }}
                        className="min-h-[44px] max-w-[160px] rounded-xl bg-surface-fill px-2 text-label-primary disabled:opacity-50"
                      >
                        <option value="">
                          {snoozePending === notification.id
                            ? text("saving")
                            : text("snooze")}
                        </option>
                        <option value="15">{text("fifteenMinutes")}</option>
                        <option value="60">{text("oneHour")}</option>
                        <option value="180">{text("threeHours")}</option>
                        <option value="1440">{text("oneDay")}</option>
                      </select>
                    </label>
                  )}
                  <button
                    type="button"
                    disabled={writeHold || snoozePending !== null}
                    onClick={() => handleDelete(notification)}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full hover:bg-surface-fill-secondary shrink-0"
                    aria-label={text("deleteLabel", {
                      title: notification.title,
                    })}
                  >
                    <Trash2
                      className="w-4 h-4 text-label-tertiary"
                      aria-hidden="true"
                    />
                    <span className="ml-2">{text("notificationDelete")}</span>
                  </button>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          </InsetList>
        )}
        {!loading && !loadError && (
          <div className="mt-4 space-y-3">
            {/* Paging status is for screen readers only: everyday screens do not
                show "All notifications loaded." style lines. */}
            <p ref={pageStatus} tabIndex={-1} role="status" className="sr-only">{text(partial ? "loadedScope" : "allLoaded")}</p>
            {pagingSupported === false && (
              <>
                <p role="status" className="text-footnote text-label-secondary">{text("pagingUnavailable")}</p>
                <button type="button" className="btn-tinted min-h-[44px]" onClick={() => void loadNotifications()}>{text("retry")}</button>
              </>
            )}
            {olderError && <p role="alert" className="text-subhead text-label-secondary">{olderError}</p>}
            {nextCursor && (
              <button ref={olderTrigger} type="button" className="btn-tinted min-h-[44px]" disabled={writeHold || loadingOlder || snoozePending !== null || deleteBusy} aria-busy={loadingOlder} onClick={() => void loadOlder()}>
                {text(loadingOlder ? "loading" : olderError ? "retryOlder" : "loadOlder")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
