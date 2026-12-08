"use client";

import { useEffect, useState } from "react";
import { useCoreTranslation } from "@/i18n/core";
import {
  accountDeletionStatusMessages,
  type AccountDeletionStatusMessage,
} from "@/i18n/account-deletion-status";
import type { DeleteAccountDialogProps } from "./DeleteAccountDialog";
import { loadDeleteAccountDialog } from "./load-delete-account-dialog";
import { Dialog } from "@/components/ui/dialog";
import {
  AccountDeletionLoading,
  AccountDeletionFailure,
} from "./AccountDeletionStatus";

/** Keep destructive account controls out of startup; never perform a mutation while loading. */
export default function LazyDeleteAccountDialog(
  props: DeleteAccountDialogProps,
) {
  const { t } = useCoreTranslation();
  const msg = (key: AccountDeletionStatusMessage) =>
    t(key, undefined, accountDeletionStatusMessages);
  const [Controls, setControls] = useState<Awaited<
    ReturnType<typeof loadDeleteAccountDialog>
  > | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Opening again tries the load again.
  const [wasOpen, setWasOpen] = useState(props.open);
  if (wasOpen !== props.open) {
    setWasOpen(props.open);
    if (props.open) setFailed(false);
  }
  useEffect(() => {
    if (!props.open || Controls) return;
    let active = true;
    void loadDeleteAccountDialog()
      .then((Loaded) => {
        if (active) setControls(() => Loaded);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [attempt, props.open, Controls]);
  // Keep loaded controls mounted while closed: their uncertain mutation retry
  // key must survive dismissal, exactly as in the original eager dialog.
  if (Controls) return <Controls {...props} />;
  if (!props.open) return null;
  return (
    <Dialog
      open
      onClose={props.onClose}
      title={msg("accountTitle")}
      closeLabel={msg("close")}
      testId="delete-account-dialog"
    >
      {failed ? (
        <AccountDeletionFailure
          onRetry={() => {
            setFailed(false);
            setAttempt((value) => value + 1);
          }}
        />
      ) : (
        <AccountDeletionLoading />
      )}
    </Dialog>
  );
}
