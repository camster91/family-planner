import * as React from "react";
import { Loader2, X } from "lucide-react";
import {
  friendlyTime,
  KIND_ICON,
  KIND_MESSAGE,
  type CaptureMsg,
  type Draft,
} from "./helpers";

type Props = {
  draft: Draft;
  locale: "en" | "es";
  captureRole: "parent" | "teen" | null;
  busy: boolean;
  photoBusy: boolean;
  recoveryBusyKey: string | null;
  recoveryStorageBlocked: boolean;
  confirm: () => void;
  setDraft: React.Dispatch<React.SetStateAction<Draft | null>>;
  msg: CaptureMsg;
};

/** The one proposal read from a typed phrase, with add/discard. */
export function CaptureDraftPreview({
  draft,
  locale,
  captureRole,
  busy,
  photoBusy,
  recoveryBusyKey,
  recoveryStorageBlocked,
  confirm,
  setDraft,
  msg,
}: Props) {
  const KindIcon = KIND_ICON[draft.kind];
  return (
    <div className="mt-4 rounded-xl border border-[var(--surface-separator)] p-3">
      <div className="flex items-center gap-2 text-label-secondary text-footnote mb-1">
        <KindIcon className="w-3.5 h-3.5" />
        {msg(KIND_MESSAGE[draft.kind])}
        {draft.confidence === "low" && (
          <span className="text-[var(--danger-text)]">
            {msg("lowConfidence")}
          </span>
        )}
      </div>

      <p className="text-body font-medium">{draft.title}</p>

      {draft.kind !== "listitem" && (
        <p className="text-subhead text-label-secondary">
          {friendlyTime(draft.start_time, locale, msg("noDate"))}
          {draft.location ? ` · ${draft.location}` : ""}
        </p>
      )}

      {draft.note && (
        <p className="text-footnote text-label-secondary mt-1">
          {draft.note}
        </p>
      )}

      {draft.kind === "task" && (
        <div className="mt-3 space-y-2">
          <p role="note" className="text-footnote text-label-secondary">
            {msg("taskNeedsReview")}
          </p>
          {captureRole === "parent" && (
            <a
              href="/dashboard/chores/create"
              target="_blank"
              rel="noopener noreferrer"
              className="btn-tinted min-h-[44px] inline-flex items-center"
            >
              {msg("openChoreReview")}
            </a>
          )}
        </div>
      )}
      <div className="flex gap-2 mt-3">
        {draft.kind !== "task" && (
          <button
            className="btn-filled px-4"
            onClick={confirm}
            disabled={
              busy ||
              photoBusy ||
              recoveryBusyKey !== null ||
              recoveryStorageBlocked
            }
          >
            {busy ? (
              <>
                <Loader2
                  className="w-4 h-4 animate-spin"
                  aria-hidden="true"
                />
                <span className="sr-only">{msg("adding")}</span>
              </>
            ) : (
              msg("addIt")
            )}
          </button>
        )}
        <button
          className="btn-plain min-h-[44px] min-w-[44px] px-4"
          onClick={() => setDraft(null)}
          disabled={busy}
          aria-label={msg("discard")}
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
