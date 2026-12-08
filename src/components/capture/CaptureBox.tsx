"use client";

import * as React from "react";
import { CaptureDraftBoundary } from "./CaptureDraftBoundary";
import type {
  CaptureEditableDocument,
  CaptureReviewProvenance,
} from "@/lib/capture-document";
import { Sparkles, Loader2, Check, Camera } from "lucide-react";
import { CAPTURE_CHILD_MESSAGE } from "@/lib/role-capabilities";
import { useCoreTranslation } from "@/i18n/core";
import { captureMessages, type CaptureMessage } from "@/i18n/capture";
import { useCaptureDraftText } from "@/i18n/capture-drafts";
import { Dialog } from "@/components/ui/dialog";
import type { CaptureRecoveryEnvelope } from "@/lib/capture-recovery";
import {
  CaptureClientError,
  recoveryTitle,
  type CaptureAvailability,
} from "./capture-box/helpers";
import { useCaptureBoxController } from "./capture-box/use-capture-box-controller";
import { createCaptureRecoveryActions } from "./capture-box/recovery-actions";
import { createCaptureReadActions } from "./capture-box/read-actions";
import { CaptureRecoverySection } from "./capture-box/CaptureRecoverySection";
import { CaptureDraftPreview } from "./capture-box/CaptureDraftPreview";
import { CapturePhotoPreview } from "./capture-box/CapturePhotoPreview";

// Small, focused capture box. One input. Type a phrase, confirm what it understood.
// Deliberately not a chat: there is no conversation, no history, one job.

export type CaptureBoxProps = {
  /** Called after anything is saved, so the host page can re-request its data. */
  onSaved?: () => void;
  /** Keep the existing inline card available while allowing calendar to host it in a sheet. */
  presentation?: "inline" | "sheet";
  /** Sheet visibility is controlled by the host so drafts survive dismissal. */
  open?: boolean;
  /** Called by the shared Dialog when the sheet can be dismissed. */
  onClose?: () => void;
  /** Boolean only: lets an inbox host protect navigation without copying draft content. */
  onDraftStateChange?: (pending: boolean) => void;
  /** Reports the server-side setup/role gate to a launcher host. */
  onAvailabilityChange?: (availability: CaptureAvailability) => void;
};
export type CaptureExtraction = {
  /** The owned host cancels only a foreground source read, never a mutation. */
  registerReadCancellation?: (cancel: () => void) => () => void;
  begin: () => Promise<number | null>;
  accept: (
    document: CaptureEditableDocument,
    provenance: CaptureReviewProvenance,
    epoch: number,
  ) => Promise<boolean>;
  activity: (value: { busy: boolean; hasInput: boolean }) => void;
  refuse: () => void;
};
export function CaptureBox(props: CaptureBoxProps = {}) {
  return (
    <CaptureDraftBoundary
      {...props}
      renderLegacy={(overrides) => (
        <LegacyCaptureBox {...props} {...overrides} />
      )}
      renderExtractor={(extraction) => (
        <LegacyCaptureBox
          presentation="inline"
          open={props.open}
          extraction={extraction}
          onAvailabilityChange={props.onAvailabilityChange}
        />
      )}
    />
  );
}

export function LegacyCaptureBox({
  onSaved,
  presentation = "inline",
  open = true,
  onClose,
  onAvailabilityChange,
  onDraftStateChange,
  extraction,
  recoveryOnly = false,
  privacyHidden = false,
}: CaptureBoxProps & {
  extraction?: CaptureExtraction;
  recoveryOnly?: boolean;
  privacyHidden?: boolean;
} = {}) {
  const { locale, t } = useCoreTranslation();
  const draftText = useCaptureDraftText();
  const msg = (key: CaptureMessage, params?: Record<string, string | number>) =>
    t(key, params, captureMessages);
  const localizeError = (error: unknown, fallback: CaptureMessage) =>
    error instanceof CaptureClientError
      ? msg(error.key)
      : error instanceof Error
        ? error.message
        : msg(fallback);
  const titleFor = (row: CaptureRecoveryEnvelope) =>
    recoveryTitle(row, msg("calendarEvent"), msg("groceryItem"));
  const controller = useCaptureBoxController({
    msg,
    presentation,
    open,
    privacyHidden,
    recoveryOnly,
    extraction,
    onAvailabilityChange,
    onDraftStateChange,
  });
  const {
    text,
    setText,
    busy,
    draft,
    setDraft,
    error,
    saved,
    unavailable,
    availability,
    checkingAvailability,
    childBlocked,
    captureRole,
    photoBusy,
    photoEvents,
    setPhotoEvents,
    photoNote,
    setPhotoNote,
    photoOffset,
    setPhotoOffset,
    recoveryOperations,
    recoveryBusyKey,
    recoveryMessage,
    recoveryStorageBlocked,
    reading,
    cancelRead,
    textInputRef,
    fileInputRef,
    inSheet,
    checkAvailability,
  } = controller;

  const storageRecoveryNotice = recoveryStorageBlocked ? (
    <div
      className="mt-3 rounded-lg border border-[var(--surface-separator)] p-3"
      role="alert"
    >
      <p className="text-subhead text-[var(--danger-text)]">
        {msg("recoveryStorageUnavailable")}
      </p>
      <button
        type="button"
        className="btn-plain min-h-[44px] mt-2"
        onClick={() => void checkAvailability()}
        disabled={checkingAvailability}
      >
        {checkingAvailability ? msg("checking") : msg("retryStorage")}
      </button>
    </div>
  ) : null;

  const actionContext = {
    ...controller,
    msg,
    localizeError,
    titleFor,
    draftText,
    extraction,
    recoveryOnly,
    onSaved,
  };
  const { postProposal, proposalIsRetired, checkRecovery, retryRecovery } =
    createCaptureRecoveryActions(actionContext);
  const { interpret, confirm, interpretPhoto, confirmPhoto } =
    createCaptureReadActions({
      ...actionContext,
      postProposal,
      proposalIsRetired,
    });

  const present = (children: React.ReactNode) => {
    const body = <div hidden={privacyHidden}>{children}</div>;
    if (!inSheet) return body;
    const canDismiss = !busy && !photoBusy && recoveryBusyKey === null;
    return (
      <Dialog
        open={open}
        title={msg("quickAdd")}
        description={msg("quickAddDescription")}
        onClose={canDismiss ? onClose : undefined}
        closeLabel={msg("closeQuickAdd")}
        initialFocusRef={textInputRef}
        variant="form"
        testId="capture-sheet"
      >
        {body}
      </Dialog>
    );
  };

  if (childBlocked) {
    return present(
      <div
        className="card-apple p-4 text-subhead text-label-secondary"
        role="note"
        data-testid="capture-child-blocked"
      >
        <p>{CAPTURE_CHILD_MESSAGE}</p>
        {storageRecoveryNotice}
      </div>,
    );
  }

  if (availability === "retry") {
    return present(
      <div
        className={inSheet ? "p-1" : "card-apple p-4"}
        data-testid="capture-availability-retry"
      >
        <p role="alert" className="text-subhead text-[var(--danger-text)]">
          {msg("availabilityRetry")}
        </p>
        <button
          type="button"
          className="btn-tinted min-h-[44px] mt-3"
          onClick={() => void checkAvailability()}
          disabled={checkingAvailability}
        >
          {checkingAvailability ? msg("checking") : msg("retry")}
        </button>
      </div>,
    );
  }

  // No AI key on this deployment or household: show nothing rather than a
  // dead end. The calendar's own "Add Event" still works, and a parent can
  // add a key in Settings.
  if (unavailable) {
    if (saved || error || recoveryStorageBlocked) {
      return present(
        <div className="card-apple p-4" data-testid="capture-access-boundary">
          {saved && (
            <p
              role="status"
              className="text-subhead text-[var(--success,#059669)]"
            >
              {saved}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="text-subhead text-[var(--danger-text)] mt-2"
            >
              {error}
            </p>
          )}
          {recoveryStorageBlocked && storageRecoveryNotice}
        </div>,
      );
    }
    return null;
  }

  return present(
    <div
      className={inSheet ? "p-1" : "card-apple p-4"}
      data-testid="capture-box"
    >
      {!inSheet && !recoveryOnly && (
        <div className="flex items-center gap-2 mb-3">
          <Sparkles className="w-4 h-4 text-[var(--accent)]" />
          <h2 className="text-headline">{msg("quickAdd")}</h2>
        </div>
      )}

      {!recoveryOnly && (
        <>
          <div className="flex gap-2">
            <input
              ref={textInputRef}
              className="input-apple flex-1"
              placeholder={msg("quickAddPlaceholder")}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy) interpret();
              }}
              disabled={busy}
              aria-label={msg("captureInputLabel")}
            />
            <button
              className="btn-filled px-4"
              onClick={interpret}
              disabled={busy || !text.trim()}
            >
              {busy && !draft ? (
                <>
                  <Loader2
                    className="w-4 h-4 animate-spin"
                    aria-hidden="true"
                  />
                  <span className="sr-only">{msg("reading")}</span>
                </>
              ) : (
                msg("readIt")
              )}
            </button>
          </div>

          {/* Photo capture: a flyer, timetable or appointment card. */}
          <div className="mt-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) interpretPhoto(f);
              }}
              aria-label={msg("choosePhoto")}
            />
            <button
              className="btn-plain text-footnote inline-flex items-center gap-1.5"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || photoBusy}
            >
              {photoBusy ? (
                <Loader2
                  className="w-3.5 h-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Camera className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {photoBusy ? msg("readingPhoto") : msg("takePhoto")}
            </button>
          </div>
        </>
      )}

      {reading && !extraction && (
        <button
          type="button"
          className="btn-plain min-h-11 mt-2"
          onClick={cancelRead}
        >
          {msg("cancelRead")}
        </button>
      )}

      {error && (
        <p role="alert" className="text-subhead text-[var(--danger-text)] mt-3">
          {error}
        </p>
      )}

      {saved && (
        <p
          role="status"
          className="text-subhead text-[var(--success,#059669)] mt-3 flex items-center gap-1"
        >
          <Check className="w-4 h-4" aria-hidden="true" /> {saved}
        </p>
      )}


      <CaptureRecoverySection
        recoveryOnly={recoveryOnly}
        availability={availability}
        checkingAvailability={checkingAvailability}
        recoveryOperations={recoveryOperations}
        recoveryStorageBlocked={recoveryStorageBlocked}
        recoveryMessage={recoveryMessage}
        storageRecoveryNotice={storageRecoveryNotice}
        recoveryBusyKey={recoveryBusyKey}
        busy={busy}
        photoBusy={photoBusy}
        titleFor={titleFor}
        checkRecovery={checkRecovery}
        retryRecovery={retryRecovery}
        msg={msg}
      />

      {draft && (
        <CaptureDraftPreview
          draft={draft}
          locale={locale}
          captureRole={captureRole}
          busy={busy}
          photoBusy={photoBusy}
          recoveryBusyKey={recoveryBusyKey}
          recoveryStorageBlocked={recoveryStorageBlocked}
          confirm={confirm}
          setDraft={setDraft}
          msg={msg}
        />
      )}

      {photoEvents && (
        <CapturePhotoPreview
          photoEvents={photoEvents}
          photoOffset={photoOffset}
          photoNote={photoNote}
          locale={locale}
          busy={busy}
          photoBusy={photoBusy}
          recoveryBusyKey={recoveryBusyKey}
          recoveryStorageBlocked={recoveryStorageBlocked}
          confirmPhoto={confirmPhoto}
          setPhotoEvents={setPhotoEvents}
          setPhotoNote={setPhotoNote}
          setPhotoOffset={setPhotoOffset}
          msg={msg}
        />
      )}
    </div>,
  );
}
