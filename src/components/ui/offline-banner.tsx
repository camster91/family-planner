"use client";

/**
 * App-wide "You're offline" banner (O-41). Mounted once in the dashboard
 * layout and once in the shared-tablet layout. It shows while the browser
 * reports no network, then says "Back online." for a few seconds.
 *
 * - The wrapper is always in the DOM and is a polite live region
 *   (`aria-live`, not `role="status"`, so page-level status queries are not
 *   affected), so both changes are announced once.
 * - Sticky under the top bar, never fixed to the bottom: it cannot cover the
 *   tab bar. Hidden, it has no height and changes nothing on screen.
 * - Fridge mode hides it (`data-offline-banner`, TodayBoard's chrome CSS): the
 *   board has its own offline notice with the time the data was loaded.
 * - One offline message per page: this banner is the one that says
 *   "You're offline". Lists, inventory, calendar and the Today board (app
 *   mode) only add page-specific detail under it (queued ticks, when the
 *   data was loaded), without repeating it (OFFLINE_SYNC.md).
 */
import * as React from "react";
import { Wifi, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { useOnline } from "@/components/ui/use-online";
import { useCoreTranslation } from "@/i18n/core";
import {
  offlineBannerMessages,
  type OfflineBannerMessage,
} from "@/i18n/offline-banner";

/** How long "Back online." stays before the banner goes. */
export const BACK_ONLINE_MS = 3000;

export const OFFLINE_TEXT =
  "You're offline. Some things may not load or save until you're back online.";
export const BACK_ONLINE_TEXT = "Back online.";

export function OfflineBanner({ className }: { className?: string }) {
  const { t } = useCoreTranslation();
  const msg = (key: OfflineBannerMessage) =>
    t(key, undefined, offlineBannerMessages);
  const online = useOnline();
  const [backOnline, setBackOnline] = React.useState(false);
  // Going offline drops "Back online."; coming back (only possible after
  // being offline) shows it.
  const [prevOnline, setPrevOnline] = React.useState(online);
  if (online !== prevOnline) {
    setPrevOnline(online);
    setBackOnline(online);
  }

  React.useEffect(() => {
    if (!backOnline) return;
    const timer = window.setTimeout(() => setBackOnline(false), BACK_ONLINE_MS);
    return () => window.clearTimeout(timer);
  }, [backOnline]);

  const state = !online ? "offline" : backOnline ? "back" : "hidden";

  return (
    <div
      data-offline-banner=""
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        "pointer-events-none sticky z-40 flex justify-center px-4",
        state === "hidden" ? "h-0" : "py-2",
        className,
      )}
    >
      {state !== "hidden" && (
        <p
          data-testid="app-offline-banner"
          data-state={state}
          className="pointer-events-auto flex max-w-xl items-start gap-2 rounded-[var(--radius-lg)] border border-[var(--surface-separator)] bg-[var(--surface-elevated)] px-4 py-2.5 text-[15px] leading-snug text-label-primary shadow-[var(--shadow-md)]"
        >
          {state === "offline" ? (
            <WifiOff
              className="mt-0.5 h-4 w-4 shrink-0 text-label-secondary"
              aria-hidden="true"
            />
          ) : (
            <Wifi
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success-text)]"
              aria-hidden="true"
            />
          )}
          <span>{msg(state === "offline" ? "offline" : "back")}</span>
        </p>
      )}
    </div>
  );
}
