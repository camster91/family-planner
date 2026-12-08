import * as React from "react";
import {
  assistantResponseSchema,
  ASSISTANT_REFERENCES_PROTOCOL,
  ASSISTANT_CONFIRMATION_PROTOCOL,
} from "@/lib/assistant-reference-contract";
import { canUseAssistantAction, type AssistantAction } from "@/lib/assistant-actions";
import {
  removalTargets,
  choreAssignees,
  AssistantActionError,
  ActionOutcomeUnknown,
} from "../action-client";
import {
  actionRecoveryPath,
  AssistantCopyError,
  type ChatRequest,
  isChatErrorBody,
  type Message,
  readAssistantChat,
  readTodayFreshness,
  toAssistantError,
  toChatError,
} from "./helpers";
import type { AssistantPanelController } from "./use-assistant-panel-controller";

// Sending, retrying and refreshing chat requests. Rebuilt on every render,
// exactly like the inline functions it replaces.
export function createChatActions(ctx: AssistantPanelController) {
  const {
    role,
    todayContextEnabled,
    confirmationEnabled,
    profileAssignmentEnabled,
    messages,
    setMessages,
    setSourceProof,
    action,
    setAction,
    actionKey,
    canChat,
    monotonicNow,
    voice,
    text,
    setText,
    setBusy,
    setError,
    failedChat,
    setFailedChat,
    setActionRecovery,
    includeToday,
    setTodayFreshness,
    todayExpired,
    setTodayExpired,
    setTargets,
    setSelected,
    setDeleteConfirm,
    choiceLoadFailed,
    setChoiceLoadFailed,
    lock,
    consumed,
    textRef,
    lastTodayRequest,
    features,
  } = ctx;
  async function requestChat(
    request: ChatRequest,
    preserveDraft = false,
    reviewedAction?: AssistantAction,
  ) {
    if (lock.current || !canChat) return;
    lock.current = true;
    setBusy(true);
    if (!preserveDraft) {
      setError(null);
      setFailedChat(null);
    }
    setActionRecovery(null);
    // A source refresh holds the edited proposal until a matching fresh
    // action kind is available. Failed refreshes must not erase user edits.
    if (!reviewedAction) setAction(null);
    else {
      consumed.current = true;
      setTodayExpired(true);
    }
    setSourceProof(undefined);
    setTargets([]);
    setDeleteConfirm(false);
    setChoiceLoadFailed(false);
    voice.stop();
    const { messages: next, includeToday, localNow, timeZone } = request;
    const leaseStartedAt = includeToday ? monotonicNow() : null;
    let messageFinished = false;
    try {
      if (includeToday && leaseStartedAt === null)
        throw new AssistantCopyError("todayContextUnavailable");
      const requestBody = {
        // Server-resolved citations are presentation only, never replayed as
        // provider instructions or caller-selected record authority.
        messages: next.map(({ role, content }) => ({ role, content })),
        localNow,
        timeZone,
        ...(includeToday ? { includeToday: true } : {}),
      };
      const result = await readAssistantChat({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(includeToday
            ? { "X-Assistant-References": ASSISTANT_REFERENCES_PROTOCOL }
            : {}),
          ...(includeToday && confirmationEnabled
            ? { "X-Assistant-Confirmation": ASSISTANT_CONFIRMATION_PROTOCOL }
            : {}),
        },
        body: JSON.stringify(requestBody),
      });
      if (result.kind === "unknown")
        throw new AssistantCopyError("chatUnavailable");
      if (result.kind === "network")
        throw new AssistantCopyError("chatOffline");
      if (result.kind === "unreadable")
        throw new AssistantCopyError(
          result.response.ok || result.response.status < 500
            ? "replyUnreadable"
            : "chatUnavailable",
        );
      const { response: r, body } = result;
      if (!r.ok) {
        if (r.status === 429) throw new AssistantCopyError("chatRateLimited");
        if (r.status === 413) throw new AssistantCopyError("chatTooLong");
        const errorBody = isChatErrorBody(body) ? body : null;
        if (
          errorBody?.code === "ASSISTANT_TODAY_UNAVAILABLE" ||
          errorBody?.code === "ASSISTANT_TODAY_INPUT_INVALID"
        ) {
          throw new AssistantCopyError("todayContextUnavailable");
        }
        const serverError =
          typeof errorBody?.error === "string" ? errorBody.error : "";
        if (
          errorBody?.code === "ASSISTANT_PROVIDER_NOT_CONFIGURED" ||
          serverError.toLowerCase().includes("not connected") ||
          serverError.toLowerCase().includes("ask a parent")
        ) {
          throw new AssistantCopyError("aiSetupRequired");
        }
        throw new AssistantCopyError(
          r.status >= 500 ? "chatUnavailable" : "chatFailed",
        );
      }
      const parsedReply = assistantResponseSchema.safeParse(body);
      if (!parsedReply.success) throw new AssistantCopyError("replyUnreadable");
      const responseAt = includeToday ? monotonicNow() : null;
      const freshness = includeToday
        ? readTodayFreshness(
            r.headers,
            leaseStartedAt,
            responseAt,
            document.visibilityState === "visible",
          )
        : null;
      if (includeToday && !freshness)
        throw new AssistantCopyError("todayContextUnavailable");
      const proposal = parsedReply.data;
      if (
        includeToday &&
        confirmationEnabled &&
        proposal.action &&
        proposal.action.kind !== "open" &&
        !proposal.sourceProof
      )
        throw new AssistantCopyError("todayContextUnavailable");
      if (
        reviewedAction &&
        (!proposal.action ||
          proposal.action.kind !== reviewedAction.kind ||
          !canUseAssistantAction(reviewedAction, role, features))
      )
        throw new AssistantCopyError("todayContextUnavailable");
      setSourceProof(proposal.sourceProof);
      messageFinished = true;
      setError(null);
      setFailedChat(null);
      if (!preserveDraft) setText("");
      setMessages(
        [
          ...next,
          {
            role: "assistant" as const,
            content: proposal.reply,
            ...(proposal.evidence ? { evidence: proposal.evidence } : {}),
          },
        ].slice(-12),
      );
      if (freshness) {
        setTodayFreshness(freshness);
        lastTodayRequest.current = request;
      } else {
        setTodayFreshness(null);
        lastTodayRequest.current = null;
      }
      if (
        proposal.action &&
        canUseAssistantAction(proposal.action, role, features)
      ) {
        // The proof binds the renewed source basis and action kind; it does
        // not approve a model body. Preserve deliberate human edits and still
        // require a new explicit confirmation with a new key.
        setAction(reviewedAction ?? proposal.action);
        consumed.current = false;
        actionKey.current = crypto.randomUUID();
        try {
          const choices =
            proposal.action.kind === "chore_create"
              ? await choreAssignees(profileAssignmentEnabled)
              : proposal.action.kind.endsWith("_delete")
                ? await removalTargets(proposal.action)
                : null;
          if (choices) setTargets(choices);
          setSelected("");
        } catch (e) {
          if (e instanceof ActionOutcomeUnknown) {
            // The provider reply and editable proposal are still valid. Keep
            // them in place and make recovery a GET-only choice reload.
            setChoiceLoadFailed(true);
            setTargets([]);
            setSelected("");
            // Do not overwrite a newer draft if one was entered while the
            // provider response was settling; restore only the submitted draft.
            if (textRef.current === "" || textRef.current === request.inputText)
              setText(request.inputText);
            setError(toAssistantError(e, "actionFailed"));
          } else if (e instanceof AssistantActionError) {
            // A deterministic refusal (for example, indistinguishable list
            // targets) cannot be fixed by retrying the same GET. Keep the
            // submitted draft visible and offer the canonical read-only
            // section check, matching the explicit retry path below.
            // Do not overwrite a newer draft entered while the proposal was
            // settling; restore only the submitted draft.
            if (textRef.current === "" || textRef.current === request.inputText)
              setText(request.inputText);
            const recoveryError = toAssistantError(e, "actionFailed");
            setChoiceLoadFailed(false);
            setError(recoveryError);
            setActionRecovery({
              error: recoveryError,
              href: actionRecoveryPath(proposal.action),
            });
            setAction(null);
          } else {
            throw e;
          }
        }
      }
    } catch (e) {
      if (!preserveDraft || textRef.current === request.inputText)
        setText(request.inputText);
      if (!messageFinished) setFailedChat(request);
      if (messageFinished && e instanceof AssistantActionError) {
        setError(toAssistantError(e, "actionFailed"));
      } else {
        setError(toChatError(e, "chatFailed"));
      }
      setAction(reviewedAction ?? null);
      if (reviewedAction) {
        setSourceProof(undefined);
        setTodayExpired(true);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function retryChoiceLoad() {
    const pendingAction = action;
    if (!pendingAction || !choiceLoadFailed || lock.current) return;
    if (!canUseAssistantAction(pendingAction, role, features)) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setActionRecovery(null);
    try {
      const choices =
        pendingAction.kind === "chore_create"
          ? await choreAssignees(profileAssignmentEnabled)
          : pendingAction.kind.endsWith("_delete")
            ? await removalTargets(pendingAction)
            : null;
      if (choices) setTargets(choices);
      setSelected("");
      setDeleteConfirm(false);
      setChoiceLoadFailed(false);
    } catch (e) {
      if (e instanceof ActionOutcomeUnknown) {
        setError(toAssistantError(e, "actionFailed"));
      } else {
        // A deterministic refusal such as indistinguishable list targets must
        // still close the proposal and offer its ordinary read-only check.
        setChoiceLoadFailed(false);
        const recoveryError = toAssistantError(e, "actionFailed");
        setError(recoveryError);
        setActionRecovery({
          error: recoveryError,
          href: actionRecoveryPath(pendingAction),
        });
        setAction(null);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function send(event: React.FormEvent) {
    event.preventDefault();
    const draft = text.trim();
    if (lock.current || !draft || !canChat) return;
    const next: Message[] = [
      ...messages,
      { role: "user" as const, content: draft },
    ].slice(-11);
    await requestChat({
      messages: next,
      inputText: text,
      localNow: new Date().toString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      includeToday: todayContextEnabled && includeToday,
    });
  }
  async function retryFailedChat() {
    const request = failedChat;
    if (!request || lock.current) return;
    await requestChat(
      request,
      true,
      todayExpired ? (action ?? undefined) : undefined,
    );
  }
  async function refreshTodayContext() {
    const request = lastTodayRequest.current;
    if (!request || lock.current) return;
    // The user may have typed a newer unsent question while the old preview
    // was open. Refresh the saved request, but keep that newer draft visible.
    await requestChat(
      {
        ...request,
        inputText: text,
        localNow: new Date().toString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      true,
      action ?? undefined,
    );
  }

  return {
    requestChat,
    retryChoiceLoad,
    send,
    retryFailedChat,
    refreshTodayContext,
  };
}
