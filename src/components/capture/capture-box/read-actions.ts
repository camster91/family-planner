import { runOwnedForeground } from "@/lib/owned-request-http";
import { readBoundedJsonResponse } from "@/lib/bounded-json-response";
import {
  captureReviewDocument,
  captureDocumentUnknowns,
} from "@/lib/capture-document";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import {
  CaptureClientError,
  eventPayload,
  recoveryBoundaryErrorKind,
  type PhotoEvent,
} from "./helpers";
import type {
  CaptureActionContext,
  createCaptureRecoveryActions,
} from "./recovery-actions";

type RecoveryActions = ReturnType<typeof createCaptureRecoveryActions>;

// Reading a phrase or photo into a preview, and confirming that preview.
// Rebuilt on every render, exactly like the inline functions it replaces.
export function createCaptureReadActions(
  ctx: CaptureActionContext &
    Pick<RecoveryActions, "postProposal" | "proposalIsRetired">,
) {
  const {
    text,
    setText,
    setBusy,
    draft,
    setDraft,
    setError,
    setSaved,
    setPhotoBusy,
    photoEvents,
    setPhotoEvents,
    setPhotoNote,
    setReading,
    extractionMounted,
    recoveryErrorKind,
    photoEventsRef,
    photoWorkRef,
    captureWorkRef,
    readController,
    fileInputRef,
    revokeCaptureAccess,
    msg,
    localizeError,
    draftText,
    extraction,
    recoveryOnly,
    onSaved,
    postProposal,
    proposalIsRetired,
  } = ctx;
  function confirmLegacyReplacement(): boolean {
    if (extraction || (!draft && !(photoEvents?.length ?? 0))) return true;
    return window.confirm(draftText.replaceReview);
  }

  async function interpret() {
    const phrase = text.trim();
    if (!phrase) return;
    if (!confirmLegacyReplacement()) return;
    const ownerEpoch = extraction ? await extraction.begin() : undefined;
    if (extraction && (ownerEpoch == null || !extractionMounted.current))
      return;
    if (readController.current) return;
    const controller = new AbortController();
    readController.current = controller;
    setReading(true);
    const workId = ++captureWorkRef.current;
    const current = () =>
      extractionMounted.current &&
      !controller.signal.aborted &&
      captureWorkRef.current === workId;
    setBusy(true);
    recoveryErrorKind.current = null;
    setError(null);
    setSaved(null);
    try {
      const result = await runOwnedForeground(
        async (signal) => {
          const response = await fetch("/api/capture", {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: phrase }),
          });
          // An access refusal is authoritative even when its body is empty,
          // malformed or never finishes. Do not let decoding retain private
          // proposals/recovery after the session has lost access.
          const body =
            response.status === 401 || response.status === 403
              ? null
              : await readBoundedJsonResponse(response, signal, 256 * 1024);
          return { kind: "reply" as const, response, body };
        },
        { signal: controller.signal, timeoutMs: 45000 },
      );
      if (!current()) return;
      if (result.kind !== "reply")
        throw new CaptureClientError("readInterrupted");
      const res = result.response;
      if (res.status === 401 || res.status === 403) {
        const cleared = revokeCaptureAccess();
        setError(
          msg(
            cleared
              ? "recoveryAccessUnavailable"
              : "recoveryStorageUnavailable",
          ),
        );
        throw new CaptureClientError("recoveryAccessUnavailable");
      }
      if (!res.ok) throw new CaptureClientError("couldNotRead");
      const data = result.body as { draft?: unknown } | null;
      // Keep provider-response validation out of the eagerly mounted calendar
      // graph. The response must still pass the same strict schema before it
      // can enter the review document or recovery state.
      const { captureTextReview } =
        await import("@/lib/capture-review-contract");
      if (!current()) return;
      const parsed = captureTextReview.safeParse(data?.draft);
      if (!parsed.success) throw new CaptureClientError("couldNotRead");
      if (readController.current === controller) {
        readController.current = null;
        setReading(false);
      }
      if (extraction) {
        const reviewed = captureReviewDocument(
          { ...parsed.data, clientId: newIdempotencyKey(), quantity: "1" },
          null,
          null,
        );
        const accepted = await extraction.accept(
          reviewed,
          {
            source: "text-review",
            sourceUrl: null,
            confidence: parsed.data.confidence,
            unknowns: captureDocumentUnknowns(reviewed),
            evaluatedAt: Date.now(),
          },
          ownerEpoch!,
        );
        if (!current()) return;
        if (!accepted) throw new CaptureClientError("ownedStorageHold");
        setText("");
        return;
      }
      setPhotoEvents(null);
      setPhotoNote(null);
      setDraft(parsed.data);
    } catch (e) {
      if (!current()) return;
      recoveryErrorKind.current = recoveryBoundaryErrorKind(e);
      setError(localizeError(e, "couldNotRead"));
    } finally {
      if (readController.current === controller) {
        readController.current = null;
        if (extractionMounted.current) setReading(false);
      }
      if (current()) setBusy(false);
    }
  }

  async function confirm() {
    if (extraction || recoveryOnly || !draft) return;
    // A task proposal is not permission to create a calendar record or assign
    // a chore. Keep it for deliberate canonical chore review by a parent.
    if (draft.kind === "task") {
      setError(msg("taskNeedsReview"));
      return;
    }
    setBusy(true);
    recoveryErrorKind.current = null;
    setError(null);
    try {
      if (draft.kind === "listitem") {
        // Resolve the household default list and add the item in one keyed
        // server transaction so a lost list-resolution response cannot strand
        // a request without a durable receipt.
        const itemRes = await postProposal(
          "/api/capture/grocery",
          draft,
          { content: draft.title.trim(), quantity: 1 },
          draft.title,
        );
        if (!itemRes.ok) {
          const d = await itemRes.json().catch(() => ({}));
          throw new Error(
            typeof d.error === "string"
              ? d.error
              : d.error?.message || msg("groceryAddFailed"),
          );
        }
      } else {
        const res = await postProposal(
          "/api/events",
          draft,
          eventPayload(draft),
          draft.title,
        );
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(
            typeof d.error === "string"
              ? d.error
              : d.error?.message || msg("couldNotSave"),
          );
        }
      }
      setSaved(msg("addedTitle", { title: draft.title }));
      setDraft(null);
      setText("");
      onSaved?.();
    } catch (e) {
      recoveryErrorKind.current = recoveryBoundaryErrorKind(e);
      setError(localizeError(e, "couldNotSave"));
    } finally {
      setBusy(false);
    }
  }

  // Read a photo/screenshot and propose the events it contains.
  async function interpretPhoto(file: File) {
    if (!confirmLegacyReplacement()) {
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    const ownerEpoch = extraction ? await extraction.begin() : undefined;
    if (extraction && (ownerEpoch == null || !extractionMounted.current))
      return;
    if (readController.current) return;
    const controller = new AbortController();
    readController.current = controller;
    setReading(true);
    const workId = ++photoWorkRef.current;
    const current = () =>
      extractionMounted.current &&
      !controller.signal.aborted &&
      photoWorkRef.current === workId;
    setPhotoBusy(true);
    recoveryErrorKind.current = null;
    setError(null);
    setSaved(null);
    try {
      const result = await runOwnedForeground(
        async (signal) => {
          // This deadline also covers FileReader/image decode. An ignored abort
          // may finish decoding later, but must never start a provider request.
          const { downscaleImage } = await import("../capture-photo-helper");
          if (!current() || signal.aborted)
            throw new CaptureClientError("readInterrupted");
          const { base64, mimeType } = await downscaleImage(
            file,
            1600,
            signal,
            (key) => new CaptureClientError(key),
          );
          if (!current() || signal.aborted)
            throw new CaptureClientError("readInterrupted");
          if (signal.aborted) throw new Error("Capture read stopped");
          const response = await fetch("/api/capture", {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ imageBase64: base64, mimeType }),
          });
          // An access refusal is authoritative even when its body is empty,
          // malformed or never finishes. Do not let decoding retain private
          // proposals/recovery after the session has lost access.
          const body =
            response.status === 401 || response.status === 403
              ? null
              : await readBoundedJsonResponse(response, signal, 256 * 1024);
          return { kind: "reply" as const, response, body };
        },
        { signal: controller.signal, timeoutMs: 45000 },
      );
      if (!current()) return;
      if (result.kind !== "reply")
        throw new CaptureClientError("readInterrupted");
      const res = result.response;
      if (res.status === 401 || res.status === 403) {
        const cleared = revokeCaptureAccess();
        setError(
          msg(
            cleared
              ? "recoveryAccessUnavailable"
              : "recoveryStorageUnavailable",
          ),
        );
        throw new CaptureClientError("recoveryAccessUnavailable");
      }
      if (!res.ok) throw new CaptureClientError("couldNotReadPhoto");
      const data = result.body as { image?: unknown } | null;
      // Photo extraction uses the same strict validation, loaded only when a
      // photo extraction request actually returns a provider response.
      const { capturePhotoReview } =
        await import("@/lib/capture-review-contract");
      if (!current()) return;
      const parsed = capturePhotoReview.safeParse(data?.image);
      if (!parsed.success) throw new CaptureClientError("couldNotReadPhoto");
      if (readController.current === controller) {
        readController.current = null;
        setReading(false);
      }
      if (extraction) {
        const reviewed = captureReviewDocument(
          null,
          parsed.data.events.map((event) => ({
            ...event,
            clientId: newIdempotencyKey(),
          })),
          parsed.data.note ?? null,
        );
        const accepted = await extraction.accept(
          reviewed,
          {
            source: "photo-review",
            sourceUrl: null,
            confidence: parsed.data.confidence,
            unknowns: captureDocumentUnknowns(reviewed),
            evaluatedAt: Date.now(),
          },
          ownerEpoch!,
        );
        if (!current()) return;
        if (!accepted) throw new CaptureClientError("ownedStorageHold");
        return;
      }
      setDraft(null);
      setPhotoEvents(parsed.data.events);
      setPhotoNote(parsed.data.note ?? null);
    } catch (e) {
      if (!current()) return;
      recoveryErrorKind.current = recoveryBoundaryErrorKind(e);
      setError(localizeError(e, "couldNotReadPhoto"));
    } finally {
      if (readController.current === controller) {
        readController.current = null;
        if (extractionMounted.current) setReading(false);
      }
      if (photoWorkRef.current === workId) setPhotoBusy(false);
      if (current() && fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  // Add every proposed event the user has not removed. Events that fail stay
  // in the list so the person can try again or remove them.
  async function confirmPhoto() {
    if (extraction || recoveryOnly) return;
    const batch = photoEvents;
    if (!batch || batch.length === 0) return;
    const workId = ++photoWorkRef.current;
    setPhotoBusy(true);
    recoveryErrorKind.current = null;
    setError(null);
    setSaved(null);
    const total = batch.length;
    const failed: PhotoEvent[] = [];
    let added = 0;
    let processed = 0;
    let storageFailure = false;
    let accessFailure = false;
    try {
      try {
        for (const ev of batch) {
          if (proposalIsRetired(ev)) {
            processed += 1;
            continue;
          }
          const res = await postProposal(
            "/api/events",
            ev,
            eventPayload(ev),
            ev.title,
            true,
          );
          processed += 1;
          if (res.ok && !proposalIsRetired(ev)) added += 1;
          else if (!proposalIsRetired(ev)) failed.push(ev);
        }
      } catch (error) {
        // Network error: everything not yet saved counts as failed.
        failed.push(
          ...batch
            .slice(processed)
            .filter((event) => !proposalIsRetired(event)),
        );
        storageFailure =
          error instanceof CaptureClientError &&
          error.key === "recoveryStorageUnavailable";
        accessFailure =
          error instanceof CaptureClientError &&
          error.key === "recoveryAccessUnavailable";
      }

      // A successful write still needs to refresh the host even when a
      // recovery boundary cleared this preview while the batch was in flight.
      if (added > 0) onSaved?.();

      // A new photo preview or recovery boundary may have replaced this batch
      // while its request was in flight. Do not let the old completion clear
      // or overwrite the newer UI state.
      if (photoEventsRef.current !== batch) {
        // An authenticated refusal intentionally clears the private preview,
        // but a batch may already contain confirmed writes. Keep that
        // aggregate result visible in the access boundary without restoring
        // the cleared event rows.
        if (accessFailure) {
          if (added > 0) setSaved(msg("addedOf", { added, total }));
          setError(
            msg(
              added > 0
                ? "recoveryPartialFailure"
                : "recoveryAccessUnavailable",
            ),
          );
        }
        return;
      }

      const unresolved = failed.filter((event) => !proposalIsRetired(event));
      if (unresolved.length === 0) {
        if (added > 0)
          setSaved(
            msg(added === 1 ? "addedOne" : "addedMany", { count: added }),
          );
        setPhotoEvents(null);
        setPhotoNote(null);
      } else {
        setPhotoEvents(unresolved);
        if (added > 0) {
          recoveryErrorKind.current = null;
          setSaved(msg("addedOf", { added, total }));
          setError(
            storageFailure || accessFailure
              ? msg("recoveryPartialFailure")
              : msg(
                  unresolved.length === 1
                    ? "couldNotSaveOne"
                    : "couldNotSaveMany",
                  { count: unresolved.length },
                ),
          );
        } else {
          recoveryErrorKind.current = storageFailure
            ? "storage"
            : accessFailure
              ? "access"
              : null;
          setError(
            storageFailure
              ? msg("recoveryStorageUnavailable")
              : accessFailure
                ? msg("recoveryAccessUnavailable")
                : msg("couldNotSaveEvents"),
          );
        }
      }
    } finally {
      // Always release this operation's busy state, but never release a newer
      // photo read/save that started after this operation.
      if (photoWorkRef.current === workId) setPhotoBusy(false);
    }
  }

  return {
    confirmLegacyReplacement,
    interpret,
    confirm,
    interpretPhoto,
    confirmPhoto,
  };
}
