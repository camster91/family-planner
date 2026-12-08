"use client";
import Link from "next/link";
import { Dialog } from "@/components/ui/dialog";
import { actionRecoveryMessage, target } from "./assistant-panel/helpers";
import { useAssistantPanelController } from "./assistant-panel/use-assistant-panel-controller";
import { createChatActions } from "./assistant-panel/chat-actions";
import { createReviewActions } from "./assistant-panel/review-actions";
import { AssistantChatTab } from "./assistant-panel/AssistantChatTab";
import { AssistantReportTab } from "./assistant-panel/AssistantReportTab";
import { AssistantReportsTab } from "./assistant-panel/AssistantReportsTab";

export type AssistantPanelTab = "chat" | "report" | "reports";

export type AssistantPanelProps = {
  role: string;
  pathname: string;
  tab: AssistantPanelTab | null;
  panelOpen: boolean;
  onTabChange: (tab: AssistantPanelTab | null) => void;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  todayContextEnabled?: boolean;
  confirmationEnabled?: boolean;
  profileAssignmentEnabled?: boolean;
  /**
   * The household's effective Assistant feature (simple mode keeps it off).
   * Off hides the chat tab; Report / Suggest stays for every role.
   */
  assistantEnabled?: boolean;
};

export default function AssistantPanel(props: AssistantPanelProps) {
  const controller = useAssistantPanelController(props);
  const chatActions = createChatActions(controller);
  const reviewActions = createReviewActions(controller);
  const {
    role,
    pathname,
    tab,
    panelOpen,
    onClose,
    todayContextEnabled,
    messages,
    setMessages,
    sourceProof,
    action,
    setAction,
    kind,
    setKind,
    router,
    msg,
    chosenSubject,
    profileRecurrencePaused,
    reportRequest,
    reportPage,
    setReportPage,
    canChat,
    voiceStartedText,
    voice,
    open,
    close,
    t,
    locale,
    loadReports,
    text,
    setText,
    busy,
    error,
    setError,
    failedChat,
    setFailedChat,
    actionRecovery,
    setActionRecovery,
    includeToday,
    setIncludeToday,
    todayFreshness,
    setTodayFreshness,
    todayExpired,
    targets,
    selected,
    setSelected,
    deleteConfirm,
    setDeleteConfirm,
    choiceLoadFailed,
    setChoiceLoadFailed,
    title,
    setTitle,
    details,
    setDetails,
    receipt,
    reports,
    reportsLoading,
    reportsLoadFailed,
    lock,
    textRef,
    lastTodayRequest,
    features,
  } = controller;
  const {
    retryChoiceLoad,
    send,
    retryFailedChat,
    refreshTodayContext,
  } = chatActions;
  const {
    selectRemovalTarget,
    confirm,
    saveReport,
  } = reviewActions;
  const displayedError =
    tab === "chat" && actionRecovery ? actionRecovery.error : error;
  return (
    <div data-person-assistant-panel>
      <Dialog
        open={panelOpen}
        onClose={busy ? undefined : close}
        closeLabel={msg("close")}
        title={
          tab === "chat"
            ? msg("titleChat")
            : tab === "report"
              ? msg("titleReport")
              : msg("titleReports")
        }
        variant="form"
        className="sm:!max-w-2xl"
      >
        <div className="flex flex-wrap gap-2 mb-4">
          {canChat && (
            <button
              disabled={busy}
              type="button"
              className={`${target} bg-surface-fill`}
              onClick={() => open("chat")}
              aria-pressed={tab === "chat"}
            >
              {msg("tabAssistant")}
            </button>
          )}
          <button
            disabled={busy}
            type="button"
            className={`${target} bg-surface-fill`}
            onClick={() => open("report")}
            aria-pressed={tab === "report"}
          >
            {msg("tabReport")}
          </button>
          <button
            disabled={busy}
            type="button"
            className={`${target} bg-surface-fill`}
            onClick={() => open("reports")}
            aria-pressed={tab === "reports"}
          >
            {msg("tabReports")}
          </button>
        </div>
        {tab === "reports" && reportsLoadFailed && (
          <p
            role="alert"
            className="mb-3 rounded-xl bg-surface-fill p-3 text-[var(--danger-text)] break-words"
          >
            {msg("reportsLoadFailed")}
          </p>
        )}
        {displayedError && (
          <div className="mb-3 space-y-2">
            <p
              role="alert"
              className="rounded-xl bg-surface-fill p-3 text-[var(--danger-text)] break-words"
            >
              {displayedError.kind === "chat" || displayedError.kind === "copy"
                ? msg(displayedError.key)
                : displayedError.kind === "action"
                  ? msg(displayedError.key)
                  : displayedError.kind === "voice"
                    ? msg(displayedError.key)
                    : displayedError.message}
            </p>
            {displayedError.kind === "chat" &&
              failedChat &&
              !["chatRateLimited", "chatTooLong"].includes(
                displayedError.key,
              ) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void retryFailedChat()}
                  className={`${target} bg-surface-fill`}
                >
                  {msg("retryChat")}
                </button>
              )}
            {tab === "chat" && actionRecovery && (
              <Link
                href={actionRecovery.href}
                onClick={() => {
                  setError(null);
                  setActionRecovery(null);
                  close();
                }}
                className={`${target} inline-flex items-center bg-surface-fill`}
              >
                {msg(actionRecoveryMessage(actionRecovery.href))}
              </Link>
            )}
            {choiceLoadFailed && action && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void retryChoiceLoad()}
                className={`${target} bg-surface-fill`}
              >
                {msg("retryChoices")}
              </button>
            )}
          </div>
        )}
        {tab === "chat" && (
          <AssistantChatTab
            role={role}
            pathname={pathname}
            tab={tab}
            panelOpen={panelOpen}
            todayContextEnabled={todayContextEnabled}
            messages={messages}
            setMessages={setMessages}
            sourceProof={sourceProof}
            action={action}
            setAction={setAction}
            router={router}
            msg={msg}
            chosenSubject={chosenSubject}
            profileRecurrencePaused={profileRecurrencePaused}
            canChat={canChat}
            voiceStartedText={voiceStartedText}
            voice={voice}
            close={close}
            t={t}
            locale={locale}
            text={text}
            setText={setText}
            busy={busy}
            setError={setError}
            setFailedChat={setFailedChat}
            setActionRecovery={setActionRecovery}
            includeToday={includeToday}
            setIncludeToday={setIncludeToday}
            todayFreshness={todayFreshness}
            setTodayFreshness={setTodayFreshness}
            todayExpired={todayExpired}
            targets={targets}
            selected={selected}
            setSelected={setSelected}
            deleteConfirm={deleteConfirm}
            setDeleteConfirm={setDeleteConfirm}
            setChoiceLoadFailed={setChoiceLoadFailed}
            details={details}
            lock={lock}
            textRef={textRef}
            lastTodayRequest={lastTodayRequest}
            features={features}
            send={send}
            refreshTodayContext={refreshTodayContext}
            selectRemovalTarget={selectRemovalTarget}
            confirm={confirm}
          />
        )}
        {tab === "report" && (
          <AssistantReportTab
            role={role}
            pathname={pathname}
            kind={kind}
            setKind={setKind}
            msg={msg}
            reportRequest={reportRequest}
            reportPage={reportPage}
            setReportPage={setReportPage}
            busy={busy}
            title={title}
            setTitle={setTitle}
            details={details}
            setDetails={setDetails}
            receipt={receipt}
            saveReport={saveReport}
          />
        )}
        {tab === "reports" && (
          <AssistantReportsTab
            role={role}
            msg={msg}
            loadReports={loadReports}
            reports={reports}
            reportsLoading={reportsLoading}
            reportsLoadFailed={reportsLoadFailed}
          />
        )}
      </Dialog>
    </div>
  );
}
