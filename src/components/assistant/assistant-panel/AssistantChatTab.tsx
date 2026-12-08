"use client";
import { formatClockTime } from "@/lib/date-time-format";
import Link from "next/link";
import { Mic, MicOff } from "lucide-react";
import AppGuide from "../AppGuide";
import { AssistantQuickStart } from "../AssistantQuickStart";
import { MealPlanningReviewLinks } from "@/components/meals/planning/MealPlanningReviewLinks";
import { LocalVoiceDraft } from "../LocalVoiceDraft";
import { target } from "./helpers";
import { ActionProposalReview } from "./ActionProposalReview";
import type { AssistantPanelView } from "./view";

type Props = Pick<
  AssistantPanelView,
  | "role"
  | "pathname"
  | "tab"
  | "panelOpen"
  | "todayContextEnabled"
  | "messages"
  | "setMessages"
  | "sourceProof"
  | "action"
  | "setAction"
  | "router"
  | "msg"
  | "chosenSubject"
  | "profileRecurrencePaused"
  | "canChat"
  | "voiceStartedText"
  | "voice"
  | "close"
  | "t"
  | "locale"
  | "text"
  | "setText"
  | "busy"
  | "setError"
  | "setFailedChat"
  | "setActionRecovery"
  | "includeToday"
  | "setIncludeToday"
  | "todayFreshness"
  | "setTodayFreshness"
  | "todayExpired"
  | "targets"
  | "selected"
  | "setSelected"
  | "deleteConfirm"
  | "setDeleteConfirm"
  | "setChoiceLoadFailed"
  | "details"
  | "lock"
  | "textRef"
  | "lastTodayRequest"
  | "features"
  | "send"
  | "refreshTodayContext"
  | "selectRemovalTarget"
  | "confirm"
>;

/** The Assistant chat tab: today context, conversation, proposal and composer. */
export function AssistantChatTab({
  role,
  pathname,
  tab,
  panelOpen,
  todayContextEnabled,
  messages,
  setMessages,
  sourceProof,
  action,
  setAction,
  router,
  msg,
  chosenSubject,
  profileRecurrencePaused,
  canChat,
  voiceStartedText: voiceStartedTextRef,
  voice,
  close,
  t,
  locale,
  text,
  setText,
  busy,
  setError,
  setFailedChat,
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
  setChoiceLoadFailed,
  details,
  lock,
  textRef,
  lastTodayRequest: lastTodayRequestRef,
  features,
  send,
  refreshTodayContext,
  selectRemovalTarget,
  confirm,
}: Props) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-label-secondary">
        {msg(includeToday ? "chatIntroWithToday" : "chatIntro")}
      </p>
      {todayContextEnabled && canChat && (
        <label className="flex min-h-[44px] items-start gap-3 rounded-xl bg-surface-fill p-3">
          <input
            type="checkbox"
            checked={includeToday}
            disabled={busy}
            onChange={(event) => setIncludeToday(event.target.checked)}
            className="mt-1 min-h-[20px] min-w-[20px]"
          />
          <span>
            <span className="block font-semibold">
              {msg("includeToday")}
            </span>
            <span className="block text-sm text-label-secondary">
              {msg("includeTodayDescription")}
            </span>
          </span>
        </label>
      )}
      {todayFreshness && !todayExpired && (
        <p role="status" className="text-sm text-label-secondary">
          {msg("todayContextIncluded", {
            time: formatClockTime(todayFreshness.generatedAt),
          })}
        </p>
      )}
      {todayExpired && (
        <div className="rounded-xl bg-surface-fill p-3 space-y-2">
          <p role="status" className="text-sm text-label-secondary">
            {msg("todayContextExpired")}
          </p>
          <button
            type="button"
            disabled={busy || !lastTodayRequestRef.current}
            onClick={() => void refreshTodayContext()}
            className={`${target} bg-surface-fill`}
          >
            {msg("refreshTodayContext")}
          </button>
        </div>
      )}
      <div
        role="log"
        aria-label={msg("conversation")}
        aria-live="polite"
        className="space-y-3 max-h-64 overflow-y-auto"
      >
        {messages.map((m, i) => (
          <div
            key={i}
            className={`rounded-2xl p-3 whitespace-pre-wrap break-words ${m.role === "user" ? "bg-accent-tint" : "bg-surface-fill"}`}
          >
            <p>
              <span className="font-semibold">
                {m.role === "user" ? msg("you") : msg("assistant")}:{" "}
              </span>
              {m.content}
            </p>
            {Boolean(m.evidence?.length) &&
              (i === messages.length - 1 &&
              todayFreshness &&
              !todayExpired ? (
                <div className="mt-2 border-t border-[var(--surface-separator)] pt-2 text-footnote">
                  <p>{msg("sourceEvidence")}</p>
                  <ul
                    className="space-y-1"
                    aria-label={msg("sourceEvidence")}
                  >
                    {m.evidence!.map((source) => (
                      <li key={source.ref}>
                        <Link
                          href={source.href}
                          className="inline-flex min-h-11 items-center underline [overflow-wrap:anywhere]"
                          onClick={(event) => {
                            event.preventDefault();
                            if (busy || todayExpired) return;
                            void (async () => {
                              if (await router.push(source.href)) close();
                            })();
                          }}
                        >
                          {source.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="mt-2 text-footnote text-label-secondary">
                  {msg("sourceEvidenceExpired")}
                </p>
              ))}
          </div>
        ))}
      </div>
      {action && (
        <ActionProposalReview
          role={role}
          sourceProof={sourceProof}
          action={action}
          setAction={setAction}
          msg={msg}
          chosenSubject={chosenSubject}
          profileRecurrencePaused={profileRecurrencePaused}
          t={t}
          locale={locale}
          busy={busy}
          todayExpired={todayExpired}
          targets={targets}
          selected={selected}
          setSelected={setSelected}
          deleteConfirm={deleteConfirm}
          setDeleteConfirm={setDeleteConfirm}
          setChoiceLoadFailed={setChoiceLoadFailed}
          selectRemovalTarget={selectRemovalTarget}
          confirm={confirm}
        />
      )}
      <form onSubmit={send} className="space-y-2">
        <label htmlFor="assistant-message" className="font-semibold">
          {msg("yourMessage")}
        </label>
        <textarea
          id="assistant-message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={2000}
          disabled={busy}
          className="input-apple w-full min-h-24"
          placeholder={msg("messagePlaceholder")}
        />
        <div className="flex flex-wrap gap-2">
          <button
            disabled={busy || !text.trim()}
            className={`${target} bg-[var(--accent-fill)] text-white`}
            type="submit"
          >
            {busy ? msg("working") : msg("send")}
          </button>
          <button
            disabled={busy || !voice.supported}
            type="button"
            onClick={() => {
              if (voice.listening) {
                voice.stop();
                return;
              }
              window.dispatchEvent(
                new Event("herewoven:voice-input-start"),
              );
              voiceStartedTextRef.current = textRef.current;
              voice.start();
            }}
            aria-pressed={voice.listening}
            className={`${target} bg-surface-fill inline-flex items-center gap-2`}
          >
            {voice.listening ? <MicOff size={18} /> : <Mic size={18} />}{" "}
            {voice.listening ? msg("stopVoice") : msg("voiceInput")}
          </button>
          <button
            disabled={busy}
            type="button"
            onClick={() => {
              voice.stop();
              setMessages([]);
              setAction(null);
              setChoiceLoadFailed(false);
              setText("");
              setError(null);
              setFailedChat(null);
              setActionRecovery(null);
              setTodayFreshness(null);
              lastTodayRequestRef.current = null;
            }}
            className={`${target} bg-surface-fill`}
          >
            {msg("clearChat")}
          </button>
        </div>
        <LocalVoiceDraft
          enabled={panelOpen && tab === "chat" && canChat && !busy}
          contextKey={`${role}:${pathname}`}
          value={text}
          onDraft={setText}
          beforeListen={voice.stop}
        />
        <p className="text-xs text-label-secondary">
          {voice.supported
            ? msg("voiceGuidance")
            : msg("voiceUnavailable")}{" "}
          {msg("sessionOnly")}
        </p>
      </form>
      {role === "parent" && (
        <Link
          href="/dashboard/settings?setup=ai#ai-capture"
          onClick={close}
          className="inline-flex min-h-[44px] items-center text-accent"
        >
          {msg("aiSetup")}
        </Link>
      )}
      <details className="rounded-2xl border border-[var(--surface-separator)] bg-surface-fill">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)] [&::-webkit-details-marker]:hidden">
          <span>{msg("browseActions")}</span>
          <span aria-hidden="true" className="text-label-secondary">
            ⌄
          </span>
        </summary>
        <div className="border-t border-[var(--surface-separator)] p-4">
          {canChat ? (
            <AssistantQuickStart
              role={role}
              features={features}
              disabled={busy}
              canNavigate={() => !lock.current}
              onNavigated={close}
              todayActions={
                features.meals ? (
                  <MealPlanningReviewLinks
                    disabled={busy}
                    canNavigate={() => !lock.current}
                    onNavigated={close}
                  />
                ) : undefined
              }
            />
          ) : (
            <AppGuide
              role={role}
              disabled={busy}
              canNavigate={() => !lock.current}
              onNavigated={close}
            />
          )}
        </div>
      </details>
    </div>
  );
}
