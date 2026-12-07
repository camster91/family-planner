import { runOwnedForeground } from "@/lib/owned-request-http";
import { readBoundedJsonResponse } from "@/lib/bounded-json-response";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import {
  CAPTURE_RECOVERY_RETENTION_MS,
  hashCaptureRequest,
  saveCaptureRecovery,
  type CaptureRecoveryAction,
  type CaptureRecoveryEnvelope,
} from "@/lib/capture-recovery";
import type { CaptureMessage } from "@/i18n/capture";
import type { useCaptureDraftText } from "@/i18n/capture-drafts";
import type { CaptureExtraction } from "../CaptureBox";
import {
  browserRecoveryStorage,
  CaptureClientError,
  recoveryActionFor,
  type CaptureMsg,
} from "./helpers";
import type { CaptureBoxController } from "./use-capture-box-controller";

export type CaptureActionContext = CaptureBoxController & {
  msg: CaptureMsg;
  localizeError: (error: unknown, fallback: CaptureMessage) => string;
  titleFor: (row: CaptureRecoveryEnvelope) => string;
  draftText: ReturnType<typeof useCaptureDraftText>;
  extraction?: CaptureExtraction;
  recoveryOnly: boolean;
  onSaved?: () => void;
};

// Keyed writes and their recovery receipts. Rebuilt on every render, exactly
// like the inline functions it replaces, so each call sees that render's state.
export function createCaptureRecoveryActions(ctx: CaptureActionContext) {
  const {
    setDraft,
    setSaved,
    setPhotoEvents,
    setPhotoNote,
    setRecoveryBusyKey,
    setRecoveryMessage,
    setRecoveryStorageBlocked,
    recoveryMutationReady,
    receiptController,
    captureWriteController,
    recoveryEpoch,
    recoveryGuardFailure,
    recoveryIdentity,
    recoveryRows,
    operationProposals,
    retiredOperationKeys,
    photoEventsRef,
    operations,
    revokeCaptureAccess,
    syncRecoveryRows,
    msg,
    titleFor,
    onSaved,
  } = ctx;
  function operationFor(proposal: object) {
    let operation = operations.current.get(proposal);
    if (!operation) {
      operation = { key: newIdempotencyKey(), at: Date.now() };
      operations.current.set(proposal, operation);
    }
    // Server replay retention is seven days. Never silently replay an old
    // unknown operation after that window; ask the person to check the app.
    if (Date.now() - operation.at >= CAPTURE_RECOVERY_RETENTION_MS)
      throw new CaptureClientError("previewTooOld");
    return operation;
  }

  function ensureRecoveryMutationReady(): boolean {
    if (!recoveryMutationReady.current) {
      setRecoveryMessage(msg(recoveryGuardFailure.current));
      return false;
    }
    const identity = recoveryIdentity.current;
    if (!identity) {
      recoveryMutationReady.current = false;
      recoveryGuardFailure.current = "recoveryAccessUnavailable";
      setRecoveryStorageBlocked(true);
      setRecoveryMessage(msg("recoveryAccessUnavailable"));
      return false;
    }
    const saved = saveCaptureRecovery(
      browserRecoveryStorage(),
      identity.userId,
      identity.familyId,
      [...recoveryRows.current.values()],
    );
    recoveryMutationReady.current = saved;
    recoveryGuardFailure.current = saved
      ? "recoveryAccessUnavailable"
      : "recoveryStorageUnavailable";
    setRecoveryStorageBlocked(!saved);
    if (!saved) setRecoveryMessage(msg("recoveryStorageUnavailable"));
    return saved;
  }

  function rememberRecovery(row: CaptureRecoveryEnvelope) {
    const next = [...recoveryRows.current.values()].filter(
      (current) => current.key !== row.key,
    );
    next.unshift(row);
    if (!syncRecoveryRows(next))
      throw new CaptureClientError("recoveryStorageUnavailable");
  }

  function forgetRecovery(key: string) {
    syncRecoveryRows(
      [...recoveryRows.current.values()].filter((row) => row.key !== key),
    );
  }

  function retireProposal(key: string) {
    retiredOperationKeys.current.add(key);
    const proposal = operationProposals.current.get(key);
    operationProposals.current.delete(key);
    if (!proposal) return;

    // A newer text preview must survive an older receipt reconciliation.
    setDraft((current) => (current === proposal ? null : current));

    // Photo rows retain object identity through partial retries, so remove
    // precisely the terminal row and preserve every unrelated proposal.
    const currentPhotoEvents = photoEventsRef.current;
    if (currentPhotoEvents?.some((event) => event === proposal)) {
      if (currentPhotoEvents.length === 1) {
        setPhotoEvents(null);
        setPhotoNote(null);
      } else {
        setPhotoEvents((current) =>
          current ? current.filter((event) => event !== proposal) : current,
        );
      }
    }
  }

  function proposalIsRetired(proposal: object): boolean {
    const operation = operations.current.get(proposal);
    return operation ? retiredOperationKeys.current.has(operation.key) : false;
  }



  async function rememberPayload(
    action: CaptureRecoveryAction,
    operation: { key: string; at: number; body?: string },
    payload: unknown,
    title: string,
    photo: boolean,
    current: () => boolean,
  ): Promise<string> {
    const body = JSON.stringify(payload);
    if (operation.body && operation.body !== body)
      throw new CaptureClientError("previewChanged");
    operation.body = body;
    const requestHash = await hashCaptureRequest(action, payload);
    if (!current()) throw new CaptureClientError("recoveryAccessUnavailable");
    if (!requestHash) throw new CaptureClientError("couldNotPrepareRetry");
    const envelope: CaptureRecoveryEnvelope = {
      version: 1,
      key: operation.key,
      action,
      requestHash,
      body,
      title: title.trim().slice(0, 200),
      kind: action === "event.create" ? "event" : "listitem",
      createdAt: operation.at,
      photo,
    };
    rememberRecovery(envelope);
    return body;
  }

  async function postProposal(
    url: string,
    proposal: object,
    payload: unknown,
    title: string,
    photo = false,
  ): Promise<Pick<Response, "ok" | "status" | "json">> {
    if (!ensureRecoveryMutationReady()) {
      throw new CaptureClientError(recoveryGuardFailure.current);
    }
    if (receiptController.current || captureWriteController.current)
      throw new CaptureClientError("uncertainSave");
    const operation = operationFor(proposal);
    const action: CaptureRecoveryAction =
      url === "/api/events" ? "event.create" : "capture.grocery.add";
    const controller = new AbortController();
    const epoch = recoveryEpoch.current;
    captureWriteController.current = controller;
    const current = () => captureWriteController.current === controller && recoveryEpoch.current === epoch && recoveryMutationReady.current;
    try {
      const result = await runOwnedForeground(async signal => {
        try {
          const body = await rememberPayload(action, operation, payload, title, photo,
            () => current() && !signal.aborted);
          if (!current() || signal.aborted || !ensureRecoveryMutationReady())
            throw new CaptureClientError(recoveryGuardFailure.current);
          operationProposals.current.set(operation.key, proposal);
          const response = await fetch(url, {
            method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operation.key },
            body, signal, credentials: "same-origin", cache: "no-store",
          });
          const data = response.status === 401 || response.status === 403
            ? null : await readBoundedJsonResponse(response, signal, 256 * 1024);
          return { kind: "reply" as const, response, data };
        } catch (error) {
          if (error instanceof CaptureClientError) return { kind: "refused" as const, error };
          throw error;
        }
      }, { signal: controller.signal, timeoutMs: 45000 });
      if (result.kind === "refused") throw result.error;
      if (!current()) throw new CaptureClientError("recoveryAccessUnavailable");
      if (result.kind !== "reply") throw new CaptureClientError("uncertainSave");
      const { response, data } = result;
      if (response.status === 401 || response.status === 403) {
        revokeCaptureAccess();
        throw new CaptureClientError("recoveryAccessUnavailable");
      }
      if (response.ok) {
        forgetRecovery(operation.key);
        operationProposals.current.delete(operation.key);
      }
      // Callers retain their status/error handling, but never read the native
      // body again outside the deadline/size gate.
      return { ok: response.ok, status: response.status, json: async () => data ?? {} };
    } catch (error) {
      if (error instanceof CaptureClientError) throw error;
      throw new CaptureClientError("uncertainSave");
    } finally {
      if (captureWriteController.current === controller) captureWriteController.current = null;
    }
  }

  async function checkRecovery(row: CaptureRecoveryEnvelope) {
    if (!ensureRecoveryMutationReady() || receiptController.current || captureWriteController.current) return;
    if (!row.requestHash) {
      forgetRecovery(row.key);
      setRecoveryMessage(msg("statusUnavailable"));
      return;
    }
    const controller = new AbortController();
    const epoch = recoveryEpoch.current;
    receiptController.current = controller;
    const current = () => receiptController.current === controller && recoveryEpoch.current === epoch && recoveryMutationReady.current;
    setRecoveryBusyKey(row.key);
    setRecoveryMessage(null);
    try {
      const result = await runOwnedForeground(async signal => {
        const response = await fetch("/api/capture/receipt", {
          headers: {
            "Idempotency-Key": row.key,
            "X-Capture-Action": row.action,
            "X-Capture-Request-Hash": row.requestHash!,
          },
          signal, credentials: "same-origin", cache: "no-store",
        });
        const data = response.status === 401 || response.status === 403
          ? null : await readBoundedJsonResponse(response, signal, 32 * 1024);
        return { kind: "reply" as const, response, data };
      }, { signal: controller.signal, timeoutMs: 15000 });
      if (!current()) return;
      if (result.kind !== "reply") throw new Error("Unconfirmed receipt read");
      const { response } = result;
      const data = result.data as { state?: string; current?: string } | null;
      if (response.status === 401 || response.status === 403) {
        revokeCaptureAccess();
      } else if (!recoveryMutationReady.current) {
        return;
      } else if (response.status === 409) {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("captureChanged"));
      } else if (!response.ok) {
        setRecoveryMessage(msg("couldNotCheck"));
      } else if (data?.state === "committed" && data?.current === "present") {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setSaved(msg("alreadyAdded", { title: titleFor(row) }));
        onSaved?.();
      } else if (data?.state === "committed" && data?.current === "removed") {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("savedRemoved"));
      } else if (data?.state === "committed") {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("savedEarlier"));
      } else if (data?.state === "pending") {
        setRecoveryMessage(msg("stillProcessing"));
      } else if (data?.state === "expired") {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("captureTooOld"));
      } else if (data?.state === "absent") {
        // A missing receipt is terminal: the server can no longer prove that
        // this local envelope is the original write, so never keep offering a
        // same-key retry from an orphaned or pruned client row.
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("noSavedResult"));
      } else {
        setRecoveryMessage(msg("noSavedResult"));
      }
    } catch {
      if (current()) setRecoveryMessage(msg("couldNotCheck"));
    } finally {
      if (receiptController.current === controller) {
        receiptController.current = null;
        setRecoveryBusyKey(null);
      }
    }
  }

  async function retryRecovery(row: CaptureRecoveryEnvelope) {
    if (!ensureRecoveryMutationReady() || receiptController.current || captureWriteController.current) return;
    if (Date.now() - row.createdAt >= CAPTURE_RECOVERY_RETENTION_MS) {
      // A request may have started just before the client-side retry window
      // closed. Reconcile the authoritative receipt first so a committed
      // present/removed resource is reported truthfully instead of being
      // discarded merely because the local clock crossed the boundary.
      await checkRecovery(row);
      return;
    }
    const controller = new AbortController();
    const epoch = recoveryEpoch.current;
    captureWriteController.current = controller;
    const current = () => captureWriteController.current === controller && recoveryEpoch.current === epoch && recoveryMutationReady.current;
    setRecoveryBusyKey(row.key);
    setRecoveryMessage(null);
    try {
      const result = await runOwnedForeground(async signal => {
        const response = await fetch(recoveryActionFor(row.action), {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": row.key },
          body: row.body, signal, credentials: "same-origin", cache: "no-store",
        });
        // Status alone drives recovery; never buffer an unused replay body.
        void response.body?.cancel().catch(() => undefined);
        return { kind: "reply" as const, response };
      }, { signal: controller.signal, timeoutMs: 45000 });
      if (!current()) return;
      if (result.kind !== "reply") throw new Error("Unconfirmed capture retry");
      const { response } = result;
      if (response.status === 401 || response.status === 403) {
        revokeCaptureAccess();
      } else if (!recoveryMutationReady.current) {
        return;
      } else if (response.ok) {
        // A successful keyed replay only proves the receipt response. Read
        // the family-scoped resource state before claiming it is present; a
        // committed item may have been deleted since the original attempt.
        // Hand off the one active lane to the bounded receipt read. Its own
        // finally owns busy-state release; an older retry cannot clear it.
        captureWriteController.current = null;
        await checkRecovery(row);
        // Storage/authority can refuse the handoff before a check starts.
        if (!receiptController.current && !captureWriteController.current && recoveryEpoch.current === epoch)
          setRecoveryBusyKey(null);
      } else if (response.status === 422) {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("captureChanged"));
      } else if (
        response.status === 404 &&
        row.action === "capture.grocery.add"
      ) {
        forgetRecovery(row.key);
        retireProposal(row.key);
        setRecoveryMessage(msg("groceryListChanged"));
      } else if (response.status === 409) {
        setRecoveryMessage(msg("originalProcessing"));
      } else {
        setRecoveryMessage(msg("couldNotSaveCapture"));
      }
    } catch {
      if (current()) setRecoveryMessage(msg("couldNotSaveCapture"));
    } finally {
      if (captureWriteController.current === controller) {
        captureWriteController.current = null;
        setRecoveryBusyKey(null);
      }
    }
  }

  return {
    operationFor,
    ensureRecoveryMutationReady,
    rememberRecovery,
    forgetRecovery,
    retireProposal,
    proposalIsRetired,
    rememberPayload,
    postProposal,
    checkRecovery,
    retryRecovery,
  };
}
