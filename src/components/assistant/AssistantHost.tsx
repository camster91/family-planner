"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { Sparkles } from "lucide-react";
import { REPORT_OPEN_EVENT } from "@/lib/report-launcher";
import { useHydrated } from "@/components/ui/use-hydrated";
import { useFeatures } from "@/components/providers/features-provider";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { useCoreTranslation } from "@/i18n/core";
import {
  assistantShellMessages,
  type AssistantShellMessage,
} from "@/i18n/assistant-shell";

type AssistantPanelTab = "chat" | "report" | "reports";

function AssistantLoading() {
  const { t } = useCoreTranslation();
  const msg = (key: AssistantShellMessage) =>
    t(key, undefined, assistantShellMessages);
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {msg("loading")}
    </span>
  );
}

const AssistantPanel = dynamic(() => import("./AssistantPanel"), {
  ssr: false,
  loading: () => <AssistantLoading />,
});

// The quick-add sheet (and its action copy) loads the first time a person
// opens it, like the assistant panel, so it is not part of every dashboard
// page's initial JavaScript.
const QuickAddDialog = dynamic(
  () =>
    import("@/components/layout/QuickAddDialog").then(
      (loaded) => loaded.QuickAddDialog,
    ),
  { ssr: false },
);

const target =
  "min-h-[44px] rounded-full px-4 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)] disabled:opacity-50";

/**
 * Dashboard launchers stay in the shell. The assistant forms, voice hook and
 * action clients are loaded only after a person opens one of these launchers,
 * keeping Today’s initial JavaScript small.
 */
export default function AssistantHost({
  role,
  todayContextEnabled = false,
  confirmationEnabled = false,
  profileAssignmentEnabled = false,
}: {
  role: string;
  todayContextEnabled?: boolean;
  confirmationEnabled?: boolean;
  profileAssignmentEnabled?: boolean;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { locale, t } = useCoreTranslation();
  const hydrated = useHydrated();
  const { features } = useFeatures();
  const msg = (key: AssistantShellMessage) =>
    hydrated || locale === "en"
      ? t(key, undefined, assistantShellMessages)
      : assistantShellMessages.en[key];
  const [tab, setTab] = React.useState<AssistantPanelTab | null>(null);
  const [panelLoaded, setPanelLoaded] = React.useState(false);
  const [panelBusy, setPanelBusy] = React.useState(false);
  const [quickAddOpen, setQuickAddOpen] = React.useState(false);
  const [quickAddLoaded, setQuickAddLoaded] = React.useState(false);
  const openQuickAddDialog = React.useCallback(() => {
    setQuickAddLoaded(true);
    setQuickAddOpen(true);
  }, []);
  const canChat = role === "parent" || role === "teen";
  // The "Ask" chat and photo import are the Assistant feature (simple mode
  // keeps it off until a parent turns it on). Quick add itself always stays.
  const assistantOn = isFeatureEnabled(features, "assistant");
  const canAsk = canChat && assistantOn;
  const hidden =
    params.get("mode") === "fridge" || pathname.startsWith("/device");
  const [launcherSuppressed, setLauncherSuppressed] = React.useState(false);

  // The launchers stay in the document flow so they cannot cover dashboard
  // content, while a browser can still focus a form control near the bottom of
  // a long section. Temporarily tuck the launchers away while an editable
  // control outside this assistant panel is focused.
  // Keep the nodes mounted so dialog focus restoration and launcher state stay
  // intact when the control blurs.
  React.useEffect(() => {
    const isEditableControl = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      if (target instanceof HTMLInputElement) {
        return ![
          "button",
          "checkbox",
          "file",
          "image",
          "radio",
          "reset",
          "submit",
        ].includes(target.type);
      }
      return (
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target.matches(
          "[contenteditable]:not([contenteditable='false']), [role='textbox']",
        )
      );
    };
    const isOutsideAssistant = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      return !target.closest(
        "[data-person-assistant], [data-person-assistant-panel]",
      );
    };
    const onFocusIn = (event: FocusEvent) => {
      if (isEditableControl(event.target) && isOutsideAssistant(event.target)) {
        setLauncherSuppressed(true);
      }
    };
    const onFocusOut = () => {
      queueMicrotask(() => {
        const active = document.activeElement;
        if (!isEditableControl(active) || !isOutsideAssistant(active)) {
          setLauncherSuppressed(false);
        }
      });
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  // A parent switching the Assistant off closes an open chat; reports stay.
  // Both resets happen while rendering, when the value changes.
  const [shownAssistantOn, setShownAssistantOn] = React.useState(assistantOn);
  if (shownAssistantOn !== assistantOn) {
    setShownAssistantOn(assistantOn);
    if (!assistantOn) setTab((current) => (current === "chat" ? null : current));
  }

  const [shownHidden, setShownHidden] = React.useState(hidden);
  if (shownHidden !== hidden) {
    setShownHidden(hidden);
    if (hidden) {
      setTab(null);
      setPanelBusy(false);
      setQuickAddOpen(false);
    }
  }

  const open = React.useCallback(
    (next: AssistantPanelTab) => {
      if (panelBusy) return;
      setPanelLoaded(true);
      setTab(next);
    },
    [panelBusy],
  );
  const close = () => {
    if (panelBusy) return;
    setTab(null);
  };

  React.useEffect(() => {
    if (hidden) return;
    const openQuickAdd = () => {
      if (!panelBusy && canChat) openQuickAddDialog();
    };
    const openAssistant = () => {
      if (canAsk) open("chat");
    };
    // Report / Suggest has no floating pill any more: Help and the user
    // menu open it with this event (every role may send a report).
    const openReport = () => open("report");
    window.addEventListener("herewoven:quick-add", openQuickAdd);
    window.addEventListener("herewoven:assistant-open", openAssistant);
    window.addEventListener(REPORT_OPEN_EVENT, openReport);
    return () => {
      window.removeEventListener("herewoven:quick-add", openQuickAdd);
      window.removeEventListener("herewoven:assistant-open", openAssistant);
      window.removeEventListener(REPORT_OPEN_EVENT, openReport);
    };
  }, [canAsk, canChat, hidden, open, openQuickAddDialog, panelBusy]);

  if (hidden) return null;
  const shellLinks = {
    calendar: isFeatureEnabled(features, "calendar")
      ? "/dashboard/calendar"
      : null,
    chores: isFeatureEnabled(features, "chores") ? "/dashboard/chores" : null,
    lists: isFeatureEnabled(features, "lists") ? "/dashboard/lists" : null,
    meals: isFeatureEnabled(features, "meals") ? "/dashboard/meals" : null,
    notes: isFeatureEnabled(features, "notes") ? "/dashboard/notes" : null,
  };
  return (
    <>
      {canChat && (
        <div
          data-person-assistant
          data-launchers-suppressed={launcherSuppressed ? "true" : undefined}
          aria-hidden={launcherSuppressed ? "true" : undefined}
          className={`relative z-30 mx-auto flex w-full flex-wrap gap-2 px-4 py-3 pb-4 transition-opacity motion-reduce:transition-none sm:px-6 lg:px-8 md:pb-6 max-[320px]:w-full max-[320px]:flex-nowrap max-[320px]:justify-end max-[320px]:border-t max-[320px]:border-[var(--surface-separator)] max-[320px]:bg-[var(--surface-grouped)] max-[320px]:px-4 max-[320px]:pt-2 ${launcherSuppressed ? "invisible pointer-events-none opacity-0" : ""}`}
        >
          {canChat && (
            <button
              type="button"
              tabIndex={launcherSuppressed ? -1 : undefined}
              data-secondary-quick-add
              onClick={openQuickAddDialog}
              disabled={panelBusy}
              className={`${target} max-[320px]:h-11 max-[320px]:w-11 max-[320px]:shrink-0 max-[320px]:justify-center max-[320px]:gap-0 max-[320px]:px-0 max-[320px]:py-0 border border-[var(--surface-separator)] bg-[var(--surface-elevated)] text-label-primary shadow-lg inline-flex items-center gap-2`}
            >
              <Sparkles size={20} aria-hidden="true" />
              <span className="max-[320px]:sr-only">
                {msg("launcherAddAsk")}
              </span>
            </button>
          )}
        </div>
      )}
      {quickAddLoaded && (
        <QuickAddDialog
          open={quickAddOpen}
          onClose={() => setQuickAddOpen(false)}
          role={role}
          links={shellLinks}
          captureHref={
            canAsk && shellLinks.calendar
              ? "/dashboard/calendar?capture=1"
              : null
          }
          onAsk={canAsk ? () => open("chat") : undefined}
        />
      )}
      {panelLoaded && (
        <AssistantPanel
          role={role}
          pathname={pathname}
          tab={tab}
          panelOpen={tab !== null}
          onTabChange={setTab}
          onClose={close}
          onBusyChange={setPanelBusy}
          todayContextEnabled={todayContextEnabled}
          confirmationEnabled={confirmationEnabled}
          profileAssignmentEnabled={profileAssignmentEnabled}
          assistantEnabled={assistantOn}
        />
      )}
    </>
  );
}
