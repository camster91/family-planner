import * as React from "react";
import { Camera, Loader2, X } from "lucide-react";
import { friendlyTime, type CaptureMsg, type PhotoEvent } from "./helpers";

type Props = {
  photoEvents: PhotoEvent[];
  photoOffset: number;
  photoNote: string | null;
  locale: "en" | "es";
  busy: boolean;
  photoBusy: boolean;
  recoveryBusyKey: string | null;
  recoveryStorageBlocked: boolean;
  confirmPhoto: () => void;
  setPhotoEvents: React.Dispatch<React.SetStateAction<PhotoEvent[] | null>>;
  setPhotoNote: React.Dispatch<React.SetStateAction<string | null>>;
  setPhotoOffset: React.Dispatch<React.SetStateAction<number>>;
  msg: CaptureMsg;
};

/** Events read from a photo, reviewed five at a time before adding. */
export function CapturePhotoPreview({
  photoEvents,
  photoOffset,
  photoNote,
  locale,
  busy,
  photoBusy,
  recoveryBusyKey,
  recoveryStorageBlocked,
  confirmPhoto,
  setPhotoEvents,
  setPhotoNote,
  setPhotoOffset,
  msg,
}: Props) {
  return (
    <div className="mt-4 rounded-xl border border-[var(--surface-separator)] p-3">
      <div className="flex items-center gap-2 text-label-secondary text-footnote mb-2">
        <Camera className="w-3.5 h-3.5" />
        {photoEvents.length === 0
          ? msg("noEventsFound")
          : msg(photoEvents.length === 1 ? "foundOne" : "foundMany", {
              count: photoEvents.length,
            })}
      </div>

      {photoEvents.length > 0 && (
        <ul className="space-y-2">
          {photoEvents.slice(photoOffset, photoOffset + 5).map((ev, i) => (
            <li key={photoOffset + i} className="flex items-start gap-2">
              <button
                className="btn-plain -my-2 min-h-[44px] min-w-[44px] p-1 shrink-0"
                aria-label={msg("removeEvent", { title: ev.title })}
                disabled={photoBusy}
                onClick={() =>
                  setPhotoEvents((prev) =>
                    prev ? prev.filter((current) => current !== ev) : prev,
                  )
                }
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <div className="min-w-0">
                <p className="text-body">{ev.title}</p>
                <p className="text-footnote text-label-secondary">
                  {friendlyTime(ev.start_time, locale, msg("noDate"))}
                  {ev.location ? ` · ${ev.location}` : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {photoEvents.length > 5 && (
        <div className="mt-3 space-y-2">
          <p className="text-footnote text-label-secondary" role="status">
            {msg("reviewWindow", {
              start: photoOffset + 1,
              end: Math.min(photoOffset + 5, photoEvents.length),
              total: photoEvents.length,
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-plain min-h-[44px]"
              disabled={photoOffset === 0 || photoBusy || busy}
              onClick={() =>
                setPhotoOffset((value) => Math.max(0, value - 5))
              }
            >
              {msg("previousPreview")}
            </button>
            <button
              type="button"
              className="btn-plain min-h-[44px]"
              disabled={
                photoOffset + 5 >= photoEvents.length || photoBusy || busy
              }
              onClick={() => setPhotoOffset((value) => value + 5)}
            >
              {msg("nextPreview")}
            </button>
          </div>
        </div>
      )}

      {photoNote && (
        <p className="text-footnote text-label-secondary mt-2">
          {photoNote}
        </p>
      )}

      <div className="flex gap-2 mt-3">
        {photoEvents.length > 0 && (
          <button
            className="btn-filled px-4"
            onClick={confirmPhoto}
            disabled={
              photoBusy ||
              busy ||
              recoveryBusyKey !== null ||
              recoveryStorageBlocked
            }
          >
            {photoBusy ? (
              <>
                <Loader2
                  className="w-4 h-4 animate-spin"
                  aria-hidden="true"
                />
                <span className="sr-only">{msg("adding")}</span>
              </>
            ) : (
              msg(photoEvents.length === 1 ? "addOne" : "addMany", {
                count: photoEvents.length,
              })
            )}
          </button>
        )}
        <button
          className="btn-plain px-4"
          onClick={() => {
            setPhotoEvents(null);
            setPhotoNote(null);
          }}
          disabled={photoBusy}
        >
          {msg("cancel")}
        </button>
      </div>
    </div>
  );
}
