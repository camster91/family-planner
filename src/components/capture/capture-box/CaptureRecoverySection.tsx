import * as React from "react";
import type { CaptureRecoveryEnvelope } from "@/lib/capture-recovery";
import type { CaptureAvailability, CaptureMsg } from "./helpers";

type Props = {
  recoveryOnly: boolean;
  availability: "loading" | CaptureAvailability;
  checkingAvailability: boolean;
  recoveryOperations: CaptureRecoveryEnvelope[];
  recoveryStorageBlocked: boolean;
  recoveryMessage: string | null;
  storageRecoveryNotice: React.ReactNode;
  recoveryBusyKey: string | null;
  busy: boolean;
  photoBusy: boolean;
  titleFor: (row: CaptureRecoveryEnvelope) => string;
  checkRecovery: (row: CaptureRecoveryEnvelope) => void;
  retryRecovery: (row: CaptureRecoveryEnvelope) => void;
  msg: CaptureMsg;
};

/** Earlier adds whose result is unknown, with check/retry controls. */
export function CaptureRecoverySection({
  recoveryOnly,
  availability,
  checkingAvailability,
  recoveryOperations,
  recoveryStorageBlocked,
  recoveryMessage,
  storageRecoveryNotice,
  recoveryBusyKey,
  busy,
  photoBusy,
  titleFor,
  checkRecovery,
  retryRecovery,
  msg,
}: Props) {
  return (
    <>
      {recoveryOnly &&
        availability === "available" &&
        !checkingAvailability &&
        recoveryOperations.length === 0 &&
        !recoveryStorageBlocked && (
          <p role="status" className="text-footnote text-label-secondary">
            {msg("noEarlierRequests")}
          </p>
        )}
      {(recoveryOperations.length > 0 ||
        recoveryMessage ||
        recoveryStorageBlocked) && (
        <section
          className="mt-4 rounded-xl border border-[var(--surface-separator)] p-3"
          aria-labelledby={
            recoveryOperations.length > 0 ? "capture-recovery-title" : undefined
          }
          data-testid="capture-recovery"
        >
          {storageRecoveryNotice}
          {recoveryOperations.length > 0 && (
            <>
              <h3 id="capture-recovery-title" className="text-body font-medium">
                {msg("needsAttention")}
              </h3>
              <p className="text-footnote text-label-secondary mt-1">
                {msg("previousAddHint")}
              </p>
              <ul className="mt-2 space-y-2">
                {recoveryOperations.map((row) => {
                  const busyRecovery = recoveryBusyKey === row.key;
                  return (
                    <li
                      key={row.key}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="text-subhead min-w-0 truncate">
                        {titleFor(row)}
                      </span>
                      <span className="flex shrink-0 gap-2">
                        <button
                          className="btn-plain min-h-[44px] px-3"
                          onClick={() => checkRecovery(row)}
                          disabled={
                            recoveryBusyKey !== null || busy || photoBusy
                          }
                          aria-label={msg("checkStatusFor", {
                            title: titleFor(row),
                          })}
                        >
                          {busyRecovery ? msg("checking") : msg("checkStatus")}
                        </button>
                        <button
                          className="btn-filled min-h-[44px] px-3"
                          onClick={() => retryRecovery(row)}
                          disabled={
                            recoveryBusyKey !== null ||
                            busy ||
                            photoBusy ||
                            !row.requestHash
                          }
                          aria-label={msg("retryFor", { title: titleFor(row) })}
                        >
                          {msg("retry")}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {recoveryMessage && (
            <p
              role="alert"
              className="text-subhead text-[var(--danger-text)] mt-3"
            >
              {recoveryMessage}
            </p>
          )}
        </section>
      )}
    </>
  );
}
