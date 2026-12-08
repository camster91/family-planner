import * as React from "react";
import { runOwnedForeground } from "@/lib/owned-request-http";
import { readBoundedJsonResponse } from "@/lib/bounded-json-response";
import {
  activateCaptureRecoveryStorage,
  clearCaptureRecoveryStorage,
  loadCaptureRecoveryState,
  saveCaptureRecovery,
  type CaptureRecoveryEnvelope,
} from "@/lib/capture-recovery";
import type { CaptureMessage } from "@/i18n/capture";
import type { CaptureBoxProps, CaptureExtraction } from "../CaptureBox";
import {
  browserRecoveryStorage,
  type CaptureAvailability,
  type CaptureMsg,
  type Draft,
  type PhotoEvent,
  type RecoveryIdentity,
} from "./helpers";

type Options = Pick<
  CaptureBoxProps,
  "presentation" | "onAvailabilityChange" | "onDraftStateChange"
> & {
  open: boolean;
  msg: CaptureMsg;
  extraction?: CaptureExtraction;
  recoveryOnly: boolean;
  privacyHidden: boolean;
};

// All of LegacyCaptureBox's state, refs, callbacks and effects, in their
// original order: the read cancellation lifecycle, the recovery boundary and
// the capture availability check. Plain actions live in recovery-actions.ts
// and read-actions.ts; markup stays in CaptureBox.tsx.
type AvailabilityCheck = {
  controller: AbortController;
  recoveringFromTransientFailure: boolean;
};
type AvailabilityRead = Awaited<ReturnType<typeof readCaptureAvailability>>;
function readCaptureAvailability(signal: AbortSignal) {
  return runOwnedForeground(
    async (signal) => {
      const response = await fetch("/api/capture", {
        cache: "no-store",
        credentials: "same-origin",
        signal,
      });
      // An authenticated refusal is a privacy boundary even when a proxy or
      // expired session supplies no readable JSON error body.
      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => undefined);
        return { kind: "reply" as const, response, body: null };
      }
      const body = await readBoundedJsonResponse(response, signal, 8192);
      return { kind: "reply" as const, response, body };
    },
    { signal },
  );
}
export function useCaptureBoxController({
  msg,
  presentation,
  open,
  privacyHidden,
  recoveryOnly,
  extraction,
  onAvailabilityChange,
  onDraftStateChange,
}: Options) {
  const extractionMounted = React.useRef(true);
  React.useEffect(() => {
    extractionMounted.current = true;
    return () => {
      extractionMounted.current = false;
    };
  }, []);
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);
  const [unavailable, setUnavailable] = React.useState(false);
  const [availability, setAvailability] = React.useState<
    "loading" | CaptureAvailability
  >("loading");
  const [checkingAvailability, setCheckingAvailability] = React.useState(false);
  const availabilityController = React.useRef<AbortController | null>(null);
  const availabilityRef = React.useRef<"loading" | CaptureAvailability>(
    "loading",
  );
  const focusAfterAvailabilityRef = React.useRef(false);
  const sheetFocusPending = React.useRef(false);
  const previousSheetOpen = React.useRef(false);
  // D4 (#102): children may not use capture; the API says so via `allowed`.
  const [childBlocked, setChildBlocked] = React.useState(false);
  const [captureRole, setCaptureRole] = React.useState<
    "parent" | "teen" | null
  >(null);
  const [photoBusy, setPhotoBusy] = React.useState(false);
  const [photoEvents, setPhotoEvents] = React.useState<PhotoEvent[] | null>(
    null,
  );
  React.useEffect(() => {
    extraction?.activity({
      busy: busy || photoBusy,
      hasInput: Boolean(text.trim()),
    });
    return () => extraction?.activity({ busy: false, hasInput: false });
  }, [extraction, busy, photoBusy, text]);
  React.useEffect(() => {
    onDraftStateChange?.(
      Boolean(text.trim()) || busy || photoBusy ||
      draft !== null || (photoEvents?.length ?? 0) > 0,
    );
  }, [text, busy, photoBusy, draft, photoEvents, onDraftStateChange]);
  const [photoNote, setPhotoNote] = React.useState<string | null>(null);
  const [photoOffset, setPhotoOffset] = React.useState(0);
  const [offsetEvents, setOffsetEvents] = React.useState(photoEvents);
  if (offsetEvents !== photoEvents) {
    setOffsetEvents(photoEvents);
    setPhotoOffset(0);
  }
  const [recoveryOperations, setRecoveryOperations] = React.useState<
    CaptureRecoveryEnvelope[]
  >([]);
  const [recoveryBusyKey, setRecoveryBusyKey] = React.useState<string | null>(
    null,
  );
  const [recoveryMessage, setRecoveryMessage] = React.useState<string | null>(
    null,
  );
  const [recoveryStorageBlocked, setRecoveryStorageBlocked] =
    React.useState(false);
  const recoveryMutationReady = React.useRef(false);
  const receiptController = React.useRef<AbortController | null>(null);
  const captureWriteController = React.useRef<AbortController | null>(null);
  const recoveryEpoch = React.useRef(0);
  const recoveryGuardFailure = React.useRef<CaptureMessage>(
    "recoveryAccessUnavailable",
  );
  const recoveryErrorKind = React.useRef<"access" | "storage" | null>(null);
  const recoveryIdentity = React.useRef<RecoveryIdentity | null>(null);
  const recoveryRows = React.useRef(new Map<string, CaptureRecoveryEnvelope>());
  // Keep the in-memory proposal associated with its persisted operation so a
  // terminal receipt can retire only the stale preview that produced it. A
  // reload has no proposal object to retire; its recovery row still remains
  // authoritative and is handled by the receipt controls below.
  const operationProposals = React.useRef(new Map<string, object>());
  const retiredOperationKeys = React.useRef(new Set<string>());
  const photoEventsRef = React.useRef<PhotoEvent[] | null>(null);
  const photoWorkRef = React.useRef(0);
  const captureWorkRef = React.useRef(0);
  const readController = React.useRef<AbortController | null>(null);
  const phraseRef = React.useRef(text);
  const [reading, setReading] = React.useState(false);
  const readInterruptedText = React.useRef(msg("readInterrupted"));
  const readInterruptedMessage = msg("readInterrupted");
  React.useLayoutEffect(() => {
    phraseRef.current = text;
    readInterruptedText.current = readInterruptedMessage;
  });
  const cancelRead = React.useCallback(() => {
    if (!readController.current) return;
    readController.current.abort();
    readController.current = null;
    captureWorkRef.current++;
    photoWorkRef.current++;
    setReading(false);
    setBusy(false);
    setPhotoBusy(false);
    extraction?.activity({
      busy: false,
      hasInput: Boolean(phraseRef.current.trim()),
    });
    if (fileInputRef.current) fileInputRef.current.value = "";
    setError(readInterruptedText.current);
  }, [extraction]);
  React.useEffect(
    () => extraction?.registerReadCancellation?.(cancelRead),
    [extraction, cancelRead],
  );
  React.useEffect(() => {
    if (!open || privacyHidden) cancelRead();
  }, [open, privacyHidden, cancelRead]);
  React.useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") cancelRead();
    };
    window.addEventListener("blur", cancelRead);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", cancelRead);
      document.removeEventListener("visibilitychange", hidden);
      readController.current?.abort();
      readController.current = null;
      availabilityController.current?.abort();
      receiptController.current?.abort();
      receiptController.current = null;
      captureWriteController.current?.abort();
      captureWriteController.current = null;
    };
  }, [cancelRead]);
  React.useEffect(
    () => () => {
      captureWorkRef.current++;
      photoWorkRef.current++;
    },
    [],
  );
  const textInputRef = React.useRef<HTMLInputElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const inSheet = presentation === "sheet";
  React.useLayoutEffect(() => {
    photoEventsRef.current = photoEvents;
  });
  // Proposal identity survives retries and partial batch filtering. Do not make
  // a fresh key after an uncertain response, or a repeated effect could result.
  const operations = React.useRef(
    new WeakMap<object, { key: string; at: number; body?: string }>(),
  );
  const clearRecoveryBoundary = React.useCallback(
    (userId?: string, familyId?: string): boolean => {
      const knownIdentity = recoveryIdentity.current;
      recoveryEpoch.current++;
      receiptController.current?.abort();
      receiptController.current = null;
      captureWriteController.current?.abort();
      captureWriteController.current = null;
      setRecoveryBusyKey(null);
      setRecoveryMessage(null);
      readController.current?.abort();
      readController.current = null;
      setReading(false);
      captureWorkRef.current++;
      photoWorkRef.current++;
      setBusy(false);
      setPhotoBusy(false);
      recoveryMutationReady.current = false;
      recoveryRows.current.clear();
      operationProposals.current.clear();
      retiredOperationKeys.current.clear();
      recoveryIdentity.current = null;
      setRecoveryOperations([]);
      setDraft(null);
      setPhotoEvents(null);
      setPhotoNote(null);
      setText("");
      setCaptureRole(null);
      recoveryErrorKind.current = null;
      setError(null);
      setSaved(null);
      const cleared = clearCaptureRecoveryStorage(
        browserRecoveryStorage(),
        userId ?? knownIdentity?.userId,
        familyId ?? knownIdentity?.familyId,
      );
      recoveryGuardFailure.current = cleared
        ? "recoveryAccessUnavailable"
        : "recoveryStorageUnavailable";
      setRecoveryStorageBlocked(!cleared);
      return cleared;
    },
    [],
  );
  const revokeCaptureAccess = React.useCallback(
    (userId?: string, familyId?: string, child = false): boolean => {
      const cleared = clearRecoveryBoundary(userId, familyId);
      extraction?.refuse();
      setChildBlocked(child);
      setUnavailable(!child);
      setAvailability("unavailable");
      onAvailabilityChange?.("unavailable");
      return cleared;
    },
    [clearRecoveryBoundary, onAvailabilityChange, extraction],
  );

  const syncRecoveryRows = React.useCallback(
    (rows: CaptureRecoveryEnvelope[]): boolean => {
      recoveryRows.current = new Map(rows.map((row) => [row.key, row]));
      setRecoveryOperations(rows);
      const identity = recoveryIdentity.current;
      if (!identity) {
        recoveryMutationReady.current = false;
        recoveryGuardFailure.current = "recoveryAccessUnavailable";
        setRecoveryStorageBlocked(true);
        return false;
      }
      const saved = saveCaptureRecovery(
        browserRecoveryStorage(),
        identity.userId,
        identity.familyId,
        rows,
      );
      recoveryMutationReady.current = saved;
      recoveryGuardFailure.current = saved
        ? "recoveryAccessUnavailable"
        : "recoveryStorageUnavailable";
      setRecoveryStorageBlocked(!saved);
      return saved;
    },
    [],
  );

  // Is capture set up on this deployment? An explicit authenticated refusal or
  // an explicit disabled/configured-off response is final for this mount. A
  // network/5xx/malformed response is transient so the launcher can recover
  // without a full page reload.
  const prepareAvailabilityCheck = React.useCallback(() => {
    const recoveringFromTransientFailure = availabilityRef.current === "retry";
    availabilityController.current?.abort();
    const controller = new AbortController();
    availabilityController.current = controller;
    recoveryMutationReady.current = false;
    recoveryEpoch.current++;
    receiptController.current?.abort();
    receiptController.current = null;
    captureWriteController.current?.abort();
    captureWriteController.current = null;
    return { controller, recoveringFromTransientFailure };
  }, []);
  const applyAvailability = React.useCallback(
    (
      check: AvailabilityCheck,
      outcome: { ok: true; result: AvailabilityRead } | { ok: false },
    ) => {
      const { controller, recoveringFromTransientFailure } = check;
      const current = () =>
        extractionMounted.current &&
        !controller.signal.aborted &&
        availabilityController.current === controller;
      if (!current()) return;
      try {
        if (!outcome.ok) throw new Error("Capture availability unavailable");
        const result = outcome.result;
        if (result.kind !== "reply")
          throw new Error("Capture availability unavailable");
        const response = result.response;
        if (response.status === 401 || response.status === 403) {
          revokeCaptureAccess();
          return;
        }
        if (!response.ok) throw new Error("Capture availability check failed");
        const value: unknown = result.body;
        if (!value || typeof value !== "object")
          throw new Error("Unreadable capture availability");
        const data = value as {
          allowed?: unknown;
          configured?: unknown;
          userId?: unknown;
          familyId?: unknown;
          role?: unknown;
        };
        if (
          typeof data.allowed !== "boolean" ||
          typeof data.configured !== "boolean"
        ) {
          throw new Error("Incomplete capture availability");
        }
        if (!data.allowed) {
          revokeCaptureAccess(
            typeof data.userId === "string" ? data.userId : undefined,
            typeof data.familyId === "string" ? data.familyId : undefined,
            true,
          );
          return;
        }
        setCaptureRole(
          data.role === "parent" || data.role === "teen" ? data.role : null,
        );
        if (!data.configured && !recoveryOnly) {
          setRecoveryStorageBlocked(false);
          setUnavailable(true);
          setAvailability("unavailable");
          onAvailabilityChange?.("unavailable");
          return;
        }
        setChildBlocked(false);
        setUnavailable(false);
        if (recoveringFromTransientFailure)
          focusAfterAvailabilityRef.current = true;
        setAvailability("available");
        onAvailabilityChange?.("available");
        if (
          typeof data.userId !== "string" ||
          typeof data.familyId !== "string" ||
          !data.userId ||
          !data.familyId
        ) {
          recoveryGuardFailure.current = "recoveryStorageUnavailable";
          setRecoveryStorageBlocked(true);
          return;
        }
        if (extraction) return;
        const identity = { userId: data.userId, familyId: data.familyId };
        const previousIdentity = recoveryIdentity.current;
        const sameIdentity =
          previousIdentity?.userId === identity.userId &&
          previousIdentity.familyId === identity.familyId;
        const pending = sameIdentity ? [...recoveryRows.current.values()] : [];
        const storage = browserRecoveryStorage();
        if (
          !storage ||
          !activateCaptureRecoveryStorage(
            storage,
            identity.userId,
            identity.familyId,
          )
        ) {
          recoveryGuardFailure.current = "recoveryStorageUnavailable";
          setRecoveryStorageBlocked(true);
          return;
        }
        recoveryIdentity.current = identity;
        const loaded = loadCaptureRecoveryState(
          storage,
          identity.userId,
          identity.familyId,
        );
        if (!loaded.storageAvailable) {
          recoveryGuardFailure.current = "recoveryStorageUnavailable";
          setRecoveryStorageBlocked(true);
          setRecoveryOperations(pending);
          recoveryRows.current = new Map(pending.map((row) => [row.key, row]));
          return;
        }
        setRecoveryStorageBlocked(false);
        setRecoveryMessage(null);
        const persisted = loaded.rows;
        const ready = syncRecoveryRows([
          ...persisted,
          ...pending.filter(
            (row) => !persisted.some((saved) => saved.key === row.key),
          ),
        ]);
        if (ready && recoveryErrorKind.current !== null) {
          recoveryErrorKind.current = null;
          setError(null);
        }
      } catch {
        if (!current()) return;
        setAvailability("retry");
        onAvailabilityChange?.("retry");
      } finally {
        if (current()) {
          availabilityController.current = null;
          setCheckingAvailability(false);
        }
      }
    },
    [
      onAvailabilityChange,
      revokeCaptureAccess,
      syncRecoveryRows,
      extraction,
      recoveryOnly,
    ],
  );
  const runAvailabilityCheck = React.useCallback(
    (check: AvailabilityCheck) =>
      readCaptureAvailability(check.controller.signal).then(
        (result) => applyAvailability(check, { ok: true, result }),
        () => applyAvailability(check, { ok: false }),
      ),
    [applyAvailability],
  );
  const checkAvailability = React.useCallback(() => {
    const check = prepareAvailabilityCheck();
    setRecoveryBusyKey(null);
    setCheckingAvailability(true);
    return runAvailabilityCheck(check);
  }, [prepareAvailabilityCheck, runAvailabilityCheck]);
  // Each new check (mount or changed inputs) starts in the checking state.
  // These are the inputs that give runAvailabilityCheck a new identity.
  const checkInputs = { onAvailabilityChange, extraction, recoveryOnly };
  const [checkShown, setCheckShown] = React.useState<typeof checkInputs | null>(
    null,
  );
  if (
    !checkShown ||
    checkShown.onAvailabilityChange !== onAvailabilityChange ||
    checkShown.extraction !== extraction ||
    checkShown.recoveryOnly !== recoveryOnly
  ) {
    setCheckShown(checkInputs);
    setRecoveryBusyKey(null);
    setCheckingAvailability(true);
  }

  React.useEffect(() => {
    void runAvailabilityCheck(prepareAvailabilityCheck());
    const refresh = () => {
      if (document.visibilityState !== "hidden") void checkAvailability();
    };
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      availabilityController.current?.abort();
    };
  }, [checkAvailability, prepareAvailabilityCheck, runAvailabilityCheck]);

  React.useEffect(() => {
    availabilityRef.current = availability;
  }, [availability]);

  React.useEffect(() => {
    const sheetOpen = inSheet && open;
    if (sheetOpen && !previousSheetOpen.current)
      sheetFocusPending.current = true;
    previousSheetOpen.current = sheetOpen;
    if (!open) sheetFocusPending.current = false;
    // The owning boundary can renew access after Dialog opens. Its hidden
    // input cannot take the initial focus until that same owner is revealed.
    if (availability !== "available" || !open || privacyHidden) return;
    if (!sheetFocusPending.current && !focusAfterAvailabilityRef.current)
      return;
    const input = textInputRef.current;
    if (!input || input.disabled) return;
    sheetFocusPending.current = false;
    focusAfterAvailabilityRef.current = false;
    input.focus();
  }, [availability, open, inSheet, privacyHidden]);

  return {
    text,
    setText,
    busy,
    setBusy,
    draft,
    setDraft,
    error,
    setError,
    saved,
    setSaved,
    unavailable,
    setUnavailable,
    availability,
    setAvailability,
    checkingAvailability,
    setCheckingAvailability,
    childBlocked,
    setChildBlocked,
    captureRole,
    setCaptureRole,
    photoBusy,
    setPhotoBusy,
    photoEvents,
    setPhotoEvents,
    photoNote,
    setPhotoNote,
    photoOffset,
    setPhotoOffset,
    recoveryOperations,
    setRecoveryOperations,
    recoveryBusyKey,
    setRecoveryBusyKey,
    recoveryMessage,
    setRecoveryMessage,
    recoveryStorageBlocked,
    setRecoveryStorageBlocked,
    reading,
    setReading,
    extractionMounted,
    availabilityController,
    availabilityRef,
    focusAfterAvailabilityRef,
    sheetFocusPending,
    previousSheetOpen,
    recoveryMutationReady,
    receiptController,
    captureWriteController,
    recoveryEpoch,
    recoveryGuardFailure,
    recoveryErrorKind,
    recoveryIdentity,
    recoveryRows,
    operationProposals,
    retiredOperationKeys,
    photoEventsRef,
    photoWorkRef,
    captureWorkRef,
    readController,
    phraseRef,
    readInterruptedText,
    cancelRead,
    textInputRef,
    fileInputRef,
    inSheet,
    operations,
    clearRecoveryBoundary,
    revokeCaptureAccess,
    syncRecoveryRows,
    checkAvailability,
  };
}

export type CaptureBoxController = ReturnType<typeof useCaptureBoxController>;
