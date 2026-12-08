import * as React from "react";
import {
  FEEDBACK_VIEW_HEADER,
  FEEDBACK_SUMMARY_VIEW,
} from "@/lib/feedback-response-contract";
import { requestOwnedJson } from "@/lib/owned-request-http";
import { assistantDestination, canUseAssistantAction } from "@/lib/assistant-actions";
import {
  executeAssistantAction,
  previewRemovalTarget,
  AssistantActionPreflightError,
  AssistantSourceRefusal,
} from "../action-client";
import { actionRecoveryPath, AssistantCopyError, toAssistantError } from "./helpers";
import type { AssistantPanelController } from "./use-assistant-panel-controller";

// Reviewing and confirming a proposed action, and saving a report.
// Rebuilt on every render, exactly like the inline functions it replaces.
export function createReviewActions(ctx: AssistantPanelController) {
  const {
    role,
    pathname,
    setMessages,
    sourceProof,
    action,
    setAction,
    kind,
    router,
    msg,
    reportRequest,
    setReportPage,
    actionKey,
    monotonicNow,
    close,
    setBusy,
    setError,
    setActionRecovery,
    todayFreshness,
    todayExpired,
    setTodayExpired,
    targets,
    setTargets,
    selected,
    setSelected,
    deleteConfirm,
    setDeleteConfirm,
    setChoiceLoadFailed,
    title,
    setTitle,
    details,
    setDetails,
    setReceipt,
    lock,
    consumed,
    visibilitySuspended,
    features,
  } = ctx;
  function hasValidTodayLease(): boolean {
    if (!todayFreshness) return true;
    const now = monotonicNow();
    const valid =
      !todayExpired &&
      !visibilitySuspended.current &&
      document.visibilityState === "visible" &&
      now !== null &&
      now >= todayFreshness.leaseStartedAt &&
      now < todayFreshness.leaseExpiresAt;
    if (!valid) setTodayExpired(true);
    return valid;
  }
  async function selectRemovalTarget(id: string) {
    if (lock.current || !action || !action.kind.endsWith("_delete")) return;
    setDeleteConfirm(false);
    setSelected(id);
    if (!id || !sourceProof) return;
    const reviewedAction = action;
    const reviewedProof = sourceProof;
    lock.current = true;
    setBusy(true);
    setError(null);
    setTargets((rows) =>
      rows.map((row) =>
        row.id === id
          ? { ...row, proof: undefined, itemCount: undefined }
          : row,
      ),
    );
    try {
      const target = await previewRemovalTarget(
        reviewedAction,
        id,
        reviewedProof,
      );
      setTargets((rows) => rows.map((row) => (row.id === id ? target : row)));
    } catch (error) {
      setSelected("");
      setError(toAssistantError(error, "loadChoicesFailed"));
      if (error instanceof AssistantSourceRefusal) setTodayExpired(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (
      !action ||
      lock.current ||
      consumed.current ||
      !canUseAssistantAction(action, role, features)
    )
      return;
    if (!hasValidTodayLease()) return;
    if (action.kind === "open") {
      if (await router.push(assistantDestination(action.destination))) close();
      return;
    }
    const removing = action.kind.endsWith("_delete"),
      chosen = targets.find((t) => t.id === selected);
    if (
      removing &&
      (!chosen || !deleteConfirm || (sourceProof && !chosen.proof))
    )
      return;
    if (
      action.kind === "chore_create" &&
      (!chosen ||
        (chosen.subject?.kind === "profile" &&
          action.frequency !== "once" &&
          !chosen.subject.recurrenceSupported))
    )
      return;
    lock.current = true;
    consumed.current = true;
    setBusy(true);
    setError(null);
    setActionRecovery(null);
    setChoiceLoadFailed(false);
    try {
      await executeAssistantAction(
        action,
        actionKey.current,
        chosen,
        sourceProof,
      );
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: removing
            ? msg("removed", { title: chosen!.title })
            : msg("saved", {
                title: "title" in action ? action.title : "your change",
              }),
        },
      ]);
      setAction(null);
      setDeleteConfirm(false);
      router.refresh();
    } catch (e) {
      if (e instanceof AssistantSourceRefusal) {
        setError(toAssistantError(e, "actionFailed"));
        setTodayExpired(true);
        // Proven refusal has no new effect. A fresh reviewed proposal gets a
        // new key/proof; never retry an expired or unavailable basis blindly.
        return;
      }
      if (e instanceof AssistantActionPreflightError) {
        // Local validation or a canonical pre-effect refusal proves no new
        // effect. Keep edits; changed assignees require a read-only reload.
        consumed.current = false;
        if (e.code === "assigneeChanged") {
          setChoiceLoadFailed(true);
          setSelected("");
        }
        setError(toAssistantError(e, "actionFailed"));
        return;
      }
      const recoveryError = toAssistantError(e, "actionFailed");
      setError(recoveryError);
      // The action may have committed before its response was lost. Always
      // offer a read-only destination for checking the affected section, but
      // never reset consumed or offer a mutation retry from this state.
      setActionRecovery({
        error: recoveryError,
        href: actionRecoveryPath(action),
      });
      setAction(null);
      setChoiceLoadFailed(false);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function saveReport(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    // Retrying a lost response must use the exact original body, including
    // pathname, even if navigation changed while this draft remained mounted.
    reportRequest.current ??= {
      requestId: crypto.randomUUID(),
      kind,
      title,
      details,
      page: pathname,
    };
    const pendingReport = reportRequest.current;
    setReportPage(pendingReport.page);
    try {
      const result = await requestOwnedJson(
        "/api/feedback",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            [FEEDBACK_VIEW_HEADER]: FEEDBACK_SUMMARY_VIEW,
          },
          body: JSON.stringify(pendingReport),
        },
        64 * 1024,
      );
      if (result.kind === "unknown")
        throw new AssistantCopyError("reportSaveFailed");
      const { response: r, body } = result;
      const b =
        body && typeof body === "object"
          ? (body as { error?: unknown; report?: { id?: unknown } })
          : null;
      if (!r.ok) {
        if (typeof b?.error === "string" && b.error) throw new Error(b.error);
        throw new AssistantCopyError("reportSaveFailed");
      }
      if (typeof b?.report?.id !== "string" || !b.report.id.trim())
        throw new AssistantCopyError("reportSaveFailed");
      setReceipt(b.report.id);
      setTitle("");
      setDetails("");
      reportRequest.current = null;
      setReportPage(null);
    } catch (e) {
      setError(toAssistantError(e, "reportSaveFailed"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return {
    hasValidTodayLease,
    selectRemovalTarget,
    confirm,
    saveReport,
  };
}
