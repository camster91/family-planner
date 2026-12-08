"use client";
import * as React from "react";
import {
  FEEDBACK_VIEW_HEADER,
  FEEDBACK_SUMMARY_VIEW,
} from "@/lib/feedback-response-contract";
import { requestOwnedJson } from "@/lib/owned-request-http";
import { useDraftAwareRouter as useRouter } from "@/components/layout/owned-draft-navigation";
import { useFeatures } from "@/components/providers/features-provider";
import { type AssistantAction } from "@/lib/assistant-actions";
import { type RemovalTarget } from "../action-client";
import { useTranslation } from "@/i18n";
import { assistantMessages, type AssistantMessage } from "@/i18n/assistant";
import { useVoiceDraft } from "../use-voice-draft";
import type { AssistantPanelProps, AssistantPanelTab } from "../AssistantPanel";
import {
  type ActionRecovery,
  type AssistantError,
  type ChatRequest,
  type Message,
  type Report,
  reportRows,
  type TodayFreshness,
} from "./helpers";

// The panel's props, state, refs and effects in their original order, plus
// the tab/close handlers and the reports read that those effects use.
export function useAssistantPanelController({
  role,
  pathname,
  tab,
  panelOpen,
  onTabChange,
  onClose,
  onBusyChange,
  todayContextEnabled = false,
  confirmationEnabled = false,
  profileAssignmentEnabled = false,
  assistantEnabled = true,
}: AssistantPanelProps) {
  const router = useRouter(),
    { features } = useFeatures();
  const { t, locale } = useTranslation();
  const msg = (
    key: AssistantMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, assistantMessages);
  const [messages, setMessages] = React.useState<Message[]>([]),
    [text, setText] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState<AssistantError | null>(null),
    [failedChat, setFailedChat] = React.useState<ChatRequest | null>(null),
    [actionRecovery, setActionRecovery] = React.useState<ActionRecovery | null>(
      null,
    ),
    [includeToday, setIncludeToday] = React.useState(false),
    [todayFreshness, setTodayFreshness] = React.useState<TodayFreshness | null>(
      null,
    ),
    [todayExpired, setTodayExpired] = React.useState(false);
  const [sourceProof, setSourceProof] = React.useState<string | undefined>();
  const [action, setAction] = React.useState<AssistantAction | null>(null),
    [targets, setTargets] = React.useState<RemovalTarget[]>([]),
    [selected, setSelected] = React.useState(""),
    [deleteConfirm, setDeleteConfirm] = React.useState(false),
    [choiceLoadFailed, setChoiceLoadFailed] = React.useState(false);
  const chosenSubject = targets.find(
    (target) => target.id === selected,
  )?.subject;
  const profileRecurrencePaused =
    chosenSubject?.kind === "profile" && !chosenSubject.recurrenceSupported;
  const [kind, setKind] = React.useState("bug"),
    [title, setTitle] = React.useState(""),
    [details, setDetails] = React.useState(""),
    [receipt, setReceipt] = React.useState(""),
    [reports, setReports] = React.useState<Report[]>([]),
    [reportsLoading, setReportsLoading] = React.useState(false),
    [reportsLoadFailed, setReportsLoadFailed] = React.useState(false);
  // The page of a report whose save is being retried (shown in the form).
  const [reportPage, setReportPage] = React.useState<string | null>(null);
  const reportRequest = React.useRef<{
    requestId: string;
    kind: string;
    title: string;
    details: string;
    page: string;
  } | null>(null);
  const actionKey = React.useRef(""),
    lock = React.useRef(false),
    consumed = React.useRef(false),
    textRef = React.useRef(""),
    lastTodayRequest = React.useRef<ChatRequest | null>(null),
    lastPerformanceNow = React.useRef<number | null>(null),
    visibilitySuspended = React.useRef(false),
    reportsLoadGeneration = React.useRef(0);
  const canChat = (role === "parent" || role === "teen") && assistantEnabled;
  const monotonicNow = () => {
    const now = performance.now();
    if (!Number.isFinite(now)) return null;
    if (lastPerformanceNow.current !== null && now < lastPerformanceNow.current)
      return null;
    lastPerformanceNow.current = now;
    return now;
  };
  const voiceStartedText = React.useRef("");
  const voice = useVoiceDraft(
    panelOpen && tab === "chat" && !busy,
    (transcript) => {
      if (textRef.current !== voiceStartedText.current) {
        setError({ kind: "voice", key: "voiceDraftChanged" });
        return;
      }
      setText(transcript);
      setError((current) => current?.kind === "voice" ? null : current);
    },
    (code) => setError({ kind: "voice", key: code }),
  );
  React.useEffect(() => {
    textRef.current = text;
  }, [text]);
  React.useEffect(() => onBusyChange(busy), [busy, onBusyChange]);
  // A new Today lease starts current; the effect below ends it.
  const [leaseShown, setLeaseShown] = React.useState(todayFreshness);
  if (leaseShown !== todayFreshness) {
    setLeaseShown(todayFreshness);
    setTodayExpired(false);
  }
  React.useEffect(() => {
    if (!todayFreshness) return;
    visibilitySuspended.current = false;
    const update = () => {
      const now = monotonicNow();
      setTodayExpired(
        visibilitySuspended.current ||
          document.visibilityState !== "visible" ||
          now === null ||
          now < todayFreshness.leaseStartedAt ||
          now >= todayFreshness.leaseExpiresAt,
      );
      return now;
    };
    // Checked straight away (a lease that is already unusable ends at once)
    // and again when it runs out.
    const now = monotonicNow();
    const timer = window.setTimeout(
      update,
      now === null ||
        document.visibilityState !== "visible" ||
        now < todayFreshness.leaseStartedAt
        ? 0
        : Math.max(0, todayFreshness.leaseExpiresAt - now),
    );
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        visibilitySuspended.current = true;
        setTodayExpired(true);
        return;
      }
      // A hidden/resumed tab must request a new projection. Do not revive the
      // old lease even when its monotonic deadline has not elapsed.
      if (visibilitySuspended.current) {
        setTodayExpired(true);
        return;
      }
      update();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [todayFreshness]);
  React.useEffect(() => {
    if (panelOpen && tab === "reports") void loadReports();
    return () => {
      reportsLoadGeneration.current += 1;
    };
  }, [panelOpen, tab]);
  const pageLock = React.useRef<{
    background: Element | null;
    wasInert: boolean;
    overflow: string;
  } | null>(null);
  const releasePageLock = React.useCallback(() => {
    const lock = pageLock.current;
    if (!lock) return;
    if (!lock.wasInert) lock.background?.removeAttribute("inert");
    document.body.style.overflow = lock.overflow;
    pageLock.current = null;
  }, []);
  React.useEffect(() => {
    if (!panelOpen) return;
    const background = document.querySelector("[data-dashboard-background]");
    const lock = {
      background,
      wasInert: background?.hasAttribute("inert") ?? false,
      overflow: document.body.style.overflow,
    };
    pageLock.current = lock;
    background?.setAttribute("inert", "");
    document.body.style.overflow = "hidden";
    return () => {
      if (pageLock.current === lock) releasePageLock();
    };
  }, [panelOpen, releasePageLock]);
  const open = (next: AssistantPanelTab) => {
    if (busy) return;
    voice.stop();
    if (tab === "reports" && next !== "reports")
      reportsLoadGeneration.current += 1;
    // Tab errors belong to the tab being left. An uncertain action has its own
    // durable recovery state and is rendered again when Chat is reopened.
    setError(null);
    setDeleteConfirm(false);
    onTabChange(next);
  };
  async function loadReports() {
    const generation = ++reportsLoadGeneration.current;
    setReportsLoading(true);
    setReportsLoadFailed(false);
    try {
      const result = await requestOwnedJson(
        "/api/feedback",
        {
          method: "GET",
          headers: { [FEEDBACK_VIEW_HEADER]: FEEDBACK_SUMMARY_VIEW },
        },
        512 * 1024,
      );
      if (result.kind === "unknown" || !result.response.ok)
        throw new Error("Reports unavailable");
      const rows = reportRows(result.body);
      if (!rows) throw new Error("Invalid reports");
      if (generation !== reportsLoadGeneration.current) return;
      setReports(rows);
    } catch {
      if (generation !== reportsLoadGeneration.current) return;
      setReportsLoadFailed(true);
    } finally {
      if (generation === reportsLoadGeneration.current)
        setReportsLoading(false);
    }
  }
  const close = () => {
    if (busy) return;
    voice.stop();
    if (tab === "reports") reportsLoadGeneration.current += 1;
    // Release inert before Dialog cleanup restores the original Today opener.
    releasePageLock();
    onClose();
  };

  return {
    role,
    pathname,
    tab,
    panelOpen,
    onTabChange,
    onClose,
    onBusyChange,
    todayContextEnabled,
    confirmationEnabled,
    profileAssignmentEnabled,
    assistantEnabled,
    messages,
    setMessages,
    sourceProof,
    setSourceProof,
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
    actionKey,
    canChat,
    monotonicNow,
    voiceStartedText,
    voice,
    pageLock,
    releasePageLock,
    open,
    close,
    t,
    locale,
    loadReports,
    text,
    setText,
    busy,
    setBusy,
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
    setTodayExpired,
    targets,
    setTargets,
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
    setReceipt,
    reports,
    setReports,
    reportsLoading,
    setReportsLoading,
    reportsLoadFailed,
    setReportsLoadFailed,
    lock,
    consumed,
    textRef,
    lastTodayRequest,
    lastPerformanceNow,
    visibilitySuspended,
    reportsLoadGeneration,
    features,
  };
}

export type AssistantPanelController = ReturnType<
  typeof useAssistantPanelController
>;
