"use client";
import { Dialog } from "@/components/ui/dialog";
import type { ChoresView } from "./view";

type Props = Pick<
  ChoresView,
  | "localChores"
  | "verificationBusyIds"
  | "setVerificationDialog"
  | "verificationText"
  | "verificationCancelRef"
  | "verificationReasonRef"
  | "verificationRetryRef"
  | "submitVerification"
  | "closeVerificationDialog"
> & {
  /** Only rendered while open, so never null here. */
  verificationDialog: NonNullable<ChoresView["verificationDialog"]>;
};

/** Send a done chore back, with an optional reason. */
export function ChoreVerificationDialog({
  localChores,
  verificationBusyIds,
  verificationDialog,
  setVerificationDialog,
  verificationText,
  verificationCancelRef,
  verificationReasonRef,
  verificationRetryRef,
  submitVerification,
  closeVerificationDialog,
}: Props) {
  return (
    <Dialog
      open
      onClose={
        verificationBusyIds.has(verificationDialog.choreId)
          ? undefined
          : closeVerificationDialog
      }
      closeLabel={verificationText("close", undefined)}
      title={verificationText("dialogTitle", {
        title:
          localChores.find((c) => c.id === verificationDialog.choreId)
            ?.title ?? "",
      })}
      description={verificationText("dialogDescription", undefined)}
      initialFocusRef={verificationCancelRef}
      testId="chore-verification-dialog"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const notes = verificationDialog.notes.trim() || undefined;
          void submitVerification(
            verificationDialog.choreId,
            "reject",
            notes,
          );
        }}
        aria-busy={
          verificationBusyIds.has(verificationDialog.choreId) || undefined
        }
        className="space-y-4"
      >
        <label
          htmlFor="chore-verification-reason"
          className="block text-body font-medium text-label-primary"
        >
          {verificationText("reasonLabel", undefined)}
        </label>
        <textarea
          id="chore-verification-reason"
          ref={verificationReasonRef}
          value={verificationDialog.notes}
          onChange={(event) =>
            setVerificationDialog((current) =>
              current ? { ...current, notes: event.target.value } : current,
            )
          }
          placeholder={verificationText("reasonPlaceholder", undefined)}
          disabled={verificationBusyIds.has(verificationDialog.choreId)}
          rows={4}
          className="w-full min-h-[112px] rounded-xl border border-[var(--surface-separator)] bg-[var(--surface-fill-secondary)] px-3 py-3 text-body text-label-primary placeholder:text-label-tertiary focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-[var(--accent-text)] disabled:opacity-50"
        />
        {verificationDialog.error && (
          <p
            role="alert"
            className="rounded-lg bg-[var(--danger-fill)] px-3 py-2 text-footnote text-[var(--danger-text)]"
          >
            {verificationDialog.error}
          </p>
        )}
        <div className="flex gap-3">
          <button
            ref={verificationCancelRef}
            type="button"
            onClick={closeVerificationDialog}
            disabled={verificationBusyIds.has(verificationDialog.choreId)}
            className="flex-1 min-h-[44px] rounded-xl px-3 py-2.5 text-body font-medium text-label-secondary active:bg-[var(--surface-fill-secondary)] disabled:opacity-40"
          >
            {verificationText("cancel", undefined)}
          </button>
          <button
            ref={verificationRetryRef}
            type="submit"
            disabled={verificationBusyIds.has(verificationDialog.choreId)}
            className="btn-destructive flex-1 min-h-[44px] px-3 py-2.5 text-body font-medium disabled:opacity-40"
          >
            {verificationBusyIds.has(verificationDialog.choreId)
              ? verificationText("sendingBack", undefined)
              : verificationDialog.error
                ? verificationText("tryAgain", undefined)
                : verificationText("sendBack", undefined)}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
