"use client";

import * as React from "react";
import { useTranslation } from "@/i18n";
import type { GroceryMessage } from "@/i18n/grocery-controls";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { usePersonQueue } from "../use-person-queue";
import { useBrowserOnline } from "./use-browser-online";
import {
  QueueError,
  type OfflineQueue,
  type PersonGroceryAddOperation,
} from "@/lib/offline-queue";
import { QueueStorageRecovery } from "@/components/ui/queue-storage-recovery";
import { useListDetailText } from "@/i18n/list-detail";
import { splitListItems, splitItemText } from "./split-items";

/** Only submitted grocery text is persisted, never an unsent draft or arbitrary list fields. */
export function PersonGroceryAdd({
  userId,
  listId,
  allowNew = true,
  showCompatibilityNotice = true,
}: {
  userId: string;
  listId: string;
  allowNew?: boolean;
  showCompatibilityNotice?: boolean;
}) {
  const { t, locale } = useTranslation();
  const listText = useListDetailText();
  const router = useRouter();
  const refresh = React.useRef(router.refresh);
  refresh.current = router.refresh;
  const queueRef = React.useRef<OfflineQueue | null>(null);
  const queue = usePersonQueue(userId);
  const submitting = React.useRef(false);
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [ops, setOps] = React.useState<PersonGroceryAddOperation[]>([]);
  const [notice, setNotice] = React.useState<GroceryMessage | null>(null);
  const [error, setError] = React.useState<GroceryMessage | null>(null);
  const online = useBrowserOnline();
  const [signedOut, setSignedOut] = React.useState(false);
  const [storageReadError, setStorageReadError] = React.useState(false);
  // The queue performs an ownership-aware storage read before it can safely
  // accept a mutation. Keep the draft editable while that handshake is in
  // flight, but do not let an early click race the owner proof.
  const [queueReady, setQueueReady] = React.useState(false);
  const mounted = React.useRef(false);
  const generation = React.useRef(0);

  // Another person, list or notice mode starts from a fresh field and an
  // unsettled queue (previous-value pattern: reset while rendering). The
  // effect below retires the old submit and reads the queue again.
  const scopeKey = JSON.stringify([userId, listId, showCompatibilityNotice]);
  const [shownScopeKey, setShownScopeKey] = React.useState(scopeKey);
  if (shownScopeKey !== scopeKey) {
    setShownScopeKey(scopeKey);
    setBusy(false);
    setText("");
    setError(null);
    setNotice(null);
    setSignedOut(false);
    setStorageReadError(false);
    setQueueReady(false);
  }

  React.useEffect(() => {
    if (!queue) return;
    const effectGeneration = generation;
    mounted.current = true;
    generation.current++;
    submitting.current = false;
    queueRef.current = queue;
    let active = true;
    const update = () => {
      if (active) setStorageReadError(queue.hasStorageReadError());
      if (active && showCompatibilityNotice && queue.requiresCompatibleClient())
        setNotice("compatibleClient");
      if (active)
        setOps(
          queue
            .list()
            .filter(
              (o): o is PersonGroceryAddOperation =>
                o.action === "list-item.grocery-add" &&
                o.payload.listId === listId,
            ),
        );
    };
    const unsubscribe = queue.subscribe((event) => {
      if (!active) return;
      update();
      if (
        event.type === "synced" &&
        event.op.action === "list-item.grocery-add" &&
        event.op.payload.listId === listId
      ) {
        // A replay may refer to an item deleted since the original add. Do not
        // insert the old response as a new row: refresh canonical server props.
        refresh.current();
        setNotice("confirmed");
      }
      if (event.type === "auth-lost") {
        generation.current++;
        submitting.current = false;
        setBusy(false);
        setText("");
        setSignedOut(true);
        setNotice(null);
        setError(null);
      }
      if (event.type === "dropped") setNotice("dropped");
    });
    void queue.ready
      .then(() => {
        if (active) {
          update();
          setQueueReady(true);
        }
      })
      .catch(() => {
        // createOfflineQueue normally resolves `ready` after exposing its
        // recovery state. Keep this boundary fail-closed if a future queue
        // implementation rejects instead: the input stays available for a
        // draft, while submit remains blocked until recovery is explicit.
        if (active) {
          setStorageReadError(true);
          setQueueReady(true);
        }
      });
    return () => {
      active = false;
      mounted.current = false;
      effectGeneration.current++;
      unsubscribe();
      queueRef.current = null;
      setQueueReady(false);
      setStorageReadError(false);
    };
  }, [queue, listId, showCompatibilityNotice]);

  const submit = async () => {
    const content = text.trim();
    if (!allowNew || signedOut || !content || submitting.current) return;
    // Several items typed at once ("milk, eggs and 2 bread") are queued one
    // by one through the same offline queue; one item is queued as before.
    const many = splitListItems(content, locale);
    const entries: { content: string; quantity?: number }[] = many
      ? many.map((item) =>
          item.quantity > 1
            ? { content: item.content, quantity: item.quantity }
            : { content: item.content },
        )
      : [{ content }];
    if (entries.some((entry) => entry.content.length > 500)) {
      setError("personLength");
      return;
    }
    const queue = queueRef.current;
    if (!queue || !queueReady) {
      setError("loading");
      return;
    }
    // A settled queue may still be paused for unreadable or incompatible
    // storage. Keep the typed draft, but do not attempt a mutation until the
    // explicit recovery path clears that state.
    if (queue.hasStorageReadError() || queue.requiresCompatibleClient()) {
      setError(null);
      return;
    }
    submitting.current = true;
    const submittingGeneration = generation.current;
    setBusy(true);
    setError(null);
    let index = 0;
    try {
      let op: Awaited<ReturnType<OfflineQueue["enqueue"]>> | null = null;
      for (; index < entries.length; index++) {
        op = await queue.enqueue("list-item.grocery-add", {
          listId,
          ...entries[index],
        });
        if (!mounted.current || generation.current !== submittingGeneration)
          return;
      }
      if (!op) return;
      setText("");
      // An immediate send may finish before enqueue returns. Keep its confirmed
      // notice rather than replace it with a premature queued/saved claim.
      if (queue.list().some((o) => o.id === op.id))
        setNotice(op.durable ? "queued" : "pageOnly");
    } catch (caught) {
      if (mounted.current && generation.current === submittingGeneration) {
        // Items already queued stay queued; only the rest stay in the field.
        if (index > 0)
          setText(
            entries
              .slice(index)
              .map((entry) =>
                splitItemText({
                  content: entry.content,
                  quantity: entry.quantity ?? 1,
                }),
              )
              .join("\n"),
          );
        if (
          caught instanceof QueueError &&
          caught.code === "STORAGE_UNAVAILABLE"
        ) {
          // QueueStorageRecovery owns this persistent state outside the input
          // card; keep the draft without duplicating its notice.
          setError(null);
        } else {
          setError(
            caught instanceof QueueError && caught.code === "QUEUE_FULL"
              ? "full"
              : caught instanceof QueueError &&
                  caught.code === "COMPATIBLE_CLIENT_REQUIRED"
                ? "compatibleClient"
                : "queueFailed",
          );
        }
      }
    } finally {
      if (generation.current === submittingGeneration) {
        submitting.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  };

  const remove = async (id: string) => {
    const removingGeneration = generation.current;
    await queueRef.current?.discard(id);
    if (mounted.current && generation.current === removingGeneration)
      setNotice("removed");
  };

  const queueCanSubmit =
    queueReady &&
    queue !== null &&
    !storageReadError &&
    !queue.hasStorageReadError() &&
    !queue.requiresCompatibleClient();
  const preview = allowNew ? splitListItems(text, locale) : null;

  if (
    !allowNew &&
    ops.length === 0 &&
    !notice &&
    !signedOut &&
    !(showCompatibilityNotice && storageReadError)
  )
    return null;
  return (
    <section
      aria-label={t("groceries.personSection")}
      data-queue-settled={queueReady ? "true" : "false"}
      className="space-y-3"
    >
      {showCompatibilityNotice && <QueueStorageRecovery queue={queue} />}
      {allowNew && !signedOut && !queueReady && (
        <p role="status" className="text-footnote text-label-secondary">
          {t("groceries.loading")}
        </p>
      )}
      {allowNew && !signedOut && (
        <div className="card-apple px-4 py-3">
          <div className="flex items-center gap-3">
            <Plus
              className="w-5 h-5 text-label-tertiary shrink-0"
              aria-hidden="true"
            />
            {/* Enter adds; Shift+Enter starts a new line (one item per line). */}
            <textarea
              rows={Math.min(Math.max(text.split("\n").length, 1), 6)}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={t("groceries.placeholder")}
              aria-label={t("groceries.inputLabel")}
              aria-invalid={error ? true : undefined}
              aria-describedby={
                [
                  error ? "grocery-add-error" : null,
                  preview ? "grocery-add-preview" : null,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              disabled={busy}
              className="min-w-0 flex-1 resize-none bg-transparent py-2 text-body text-label-primary placeholder:text-label-tertiary outline-none"
            />
            {text.trim() && (
              <button
                type="button"
                onClick={() => void submit()}
                disabled={busy || !queueCanSubmit}
                className="min-h-[44px] min-w-[44px] px-2 -mr-2 text-[var(--accent)] text-subhead font-medium disabled:opacity-50"
              >
                {t("groceries.add")}
              </button>
            )}
          </div>
          {preview && (
            <p
              id="grocery-add-preview"
              role="status"
              data-testid="grocery-add-preview"
              className="pt-2 text-footnote text-label-secondary [overflow-wrap:break-word]"
            >
              {listText("addPreview", {
                count: preview.length,
                items: preview.map(splitItemText).join(" · "),
              })}
            </p>
          )}
          {error && (
            <p
              id="grocery-add-error"
              role="alert"
              className="pt-2 text-footnote text-[var(--danger-text)]"
            >
              {t(`groceries.${error}`)}
            </p>
          )}
        </div>
      )}
      {signedOut && (
        <p className="text-subhead text-label-primary">
          {t("groceries.signInRequired")}{" "}
          <a
            href="/login"
            className="inline-flex min-h-[44px] items-center text-[var(--accent)] underline"
          >
            {t("groceries.signIn")}
          </a>
        </p>
      )}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="text-footnote text-label-secondary"
        >
          <p>{t(`groceries.${notice}`)}</p>
          {notice === "confirmed" && (
            <button
              type="button"
              onClick={() => refresh.current()}
              className="min-h-[44px] text-[var(--accent)] underline"
            >
              {t("groceries.refresh")}
            </button>
          )}
        </div>
      )}
      {ops.map((op) => {
        const unsafeRetry =
          op.lastError === "EXPIRED" ||
          op.lastError === "IDEMPOTENCY_KEY_REUSED";
        const failed = op.state === "failed" || op.state === "conflict";
        const status =
          op.state === "syncing"
            ? t("groceries.adding")
            : failed
              ? unsafeRetry
                ? t("groceries.unsafe")
                : op.lastError === "NOT_FOUND"
                  ? t("groceries.notFound")
                  : op.lastError === "QUEUE_REVIEW_REQUIRED"
                    ? t("groceries.recoveredReview")
                    : op.lastError === "QUEUE_OWNER_CHANGED"
                      ? t("groceries.storageOwnerChanged")
                      : op.lastError === "QUEUE_STORAGE_UNCERTAIN"
                        ? t("groceries.storageUnavailable")
                        : t("groceries.unconfirmed")
              : t("groceries.waiting");
        return (
          <div
            key={op.id}
            className="card-apple p-4"
            data-testid="queued-grocery-add"
            data-sync-state={op.state}
          >
            <p className="text-body text-label-primary break-words">
              {op.payload.content}
              {op.payload.quantity && op.payload.quantity > 1
                ? ` × ${op.payload.quantity}`
                : ""}
            </p>
            <p className="text-footnote text-label-secondary mt-1">{status}</p>
            {op.state !== "syncing" && (
              <div
                className="flex flex-wrap gap-2 mt-2"
                role="group"
                aria-label={t("groceries.syncOptions", {
                  content: op.payload.content,
                })}
              >
                {!unsafeRetry && (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() => {
                      if (failed) void queueRef.current?.retry(op.id);
                      else void queueRef.current?.handleOnline();
                    }}
                    className="btn-tinted min-h-[44px] px-4 disabled:opacity-50"
                  >
                    {failed ? t("groceries.retryAdd") : t("groceries.tryNow")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void remove(op.id)}
                  className="min-h-[44px] px-4 text-label-secondary underline"
                >
                  {t("groceries.removeAdd")}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
