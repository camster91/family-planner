"use client";

import { target } from "./helpers";
import type { AssistantPanelView } from "./view";

type Props = Pick<
  AssistantPanelView,
  | "role"
  | "pathname"
  | "kind"
  | "setKind"
  | "msg"
  | "reportRequest"
  | "reportPage"
  | "setReportPage"
  | "busy"
  | "title"
  | "setTitle"
  | "details"
  | "setDetails"
  | "receipt"
  | "saveReport"
>;

/** Report a bug or suggest a feature. */
export function AssistantReportTab({
  role,
  pathname,
  kind,
  setKind,
  msg,
  reportRequest: reportRequestRef,
  reportPage,
  setReportPage,
  busy,
  title,
  setTitle,
  details,
  setDetails,
  receipt,
  saveReport,
}: Props) {
  // An edit makes a new report rather than a retry of the unsaved one.
  const forgetUnsaved = () => {
    reportRequestRef.current = null;
    setReportPage(null);
  };
  return (
    <form onSubmit={saveReport} className="space-y-4">
      <p className="text-sm text-label-secondary">{msg("reportIntro")}</p>
      {receipt && (
        <p
          role="status"
          className="rounded-xl bg-accent-tint p-3 break-words"
        >
          {msg("reportSaved", { receipt })}
        </p>
      )}
      <label className="block">
        {msg("type")}
        <select
          disabled={busy}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            forgetUnsaved();
          }}
          className="input-apple min-h-[44px] w-full"
        >
          <option value="bug">{msg("bug")}</option>
          <option value="feature">{msg("feature")}</option>
        </select>
      </label>
      <label className="block">
        {msg("title")}
        <input
          disabled={busy}
          required
          minLength={3}
          maxLength={200}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            forgetUnsaved();
          }}
          className="input-apple w-full"
        />
      </label>
      <div>
        <label htmlFor="feedback-details" className="block">
          {msg("details")}
        </label>
        <textarea
          id="feedback-details"
          disabled={busy}
          required
          minLength={10}
          maxLength={4000}
          value={details}
          onChange={(e) => {
            setDetails(e.target.value);
            forgetUnsaved();
          }}
          className="input-apple min-h-28 w-full"
        />
      </div>
      <p className="text-xs text-label-secondary">
        {msg("reportPage", {
          pathname: reportPage ?? pathname,
        })}
      </p>
      <button
        disabled={busy}
        type="submit"
        className={`${target} bg-[var(--accent-fill)] text-white`}
      >
        {busy ? msg("saving") : msg("saveReport")}
      </button>
    </form>
  );
}
