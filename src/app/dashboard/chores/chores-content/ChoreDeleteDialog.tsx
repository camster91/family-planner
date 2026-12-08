"use client";
import { Dialog } from "@/components/ui/dialog";
import type { ChoresView } from "./view";

type Props = Pick<
  ChoresView,
  | "message"
  | "deleteCancelRef"
  | "deleteRetryRef"
  | "deleteRefreshRef"
  | "closeDeleteDialog"
  | "submitDelete"
  | "refreshAfterDeleteMiss"
> & {
  /** Only rendered while open, so never null here. */
  deleteDialog: NonNullable<ChoresView["deleteDialog"]>;
};

/** Confirm deleting one occurrence, with retry/refresh recovery. */
export function ChoreDeleteDialog({
  deleteDialog,
  message,
  deleteCancelRef,
  deleteRetryRef,
  deleteRefreshRef,
  closeDeleteDialog,
  submitDelete,
  refreshAfterDeleteMiss,
}: Props) {
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={deleteDialog.pending ? undefined : closeDeleteDialog}
      closeLabel={message("deleteOccurrenceCancel")}
      title={message("deleteOccurrenceConfirm")}
      description={message("deleteOccurrenceDescription")}
      initialFocusRef={deleteCancelRef}
      testId="chore-delete-dialog"
    >
      <div aria-busy={deleteDialog.pending || undefined}>
        {deleteDialog.error && (
          <p
            role="alert"
            className="mb-4 rounded-lg bg-[var(--danger-fill)] px-3 py-2 text-footnote text-[var(--danger-text)]"
          >
            {deleteDialog.error}
          </p>
        )}
        <div className="flex gap-3">
          <button
            ref={deleteCancelRef}
            type="button"
            onClick={closeDeleteDialog}
            disabled={deleteDialog.pending}
            className="flex-1 min-h-[44px] rounded-xl px-3 py-2.5 text-body font-medium text-label-secondary active:bg-[var(--surface-fill-secondary)] disabled:opacity-40"
          >
            {message("deleteOccurrenceCancel")}
          </button>
          <button
            ref={deleteDialog.notFound ? deleteRefreshRef : deleteRetryRef}
            type="button"
            onClick={() =>
              deleteDialog.notFound
                ? void refreshAfterDeleteMiss(deleteDialog.choreId)
                : void submitDelete(deleteDialog.choreId)
            }
            disabled={deleteDialog.pending}
            className="btn-destructive flex-1 min-h-[44px] px-3 py-2.5 text-body font-medium disabled:opacity-40"
          >
            {deleteDialog.pending
              ? message("deleteOccurrencePending")
              : deleteDialog.notFound
                ? message("deleteOccurrenceRefresh")
                : deleteDialog.error
                  ? message("deleteOccurrenceTryAgain")
                  : message("deleteOccurrenceButton")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
