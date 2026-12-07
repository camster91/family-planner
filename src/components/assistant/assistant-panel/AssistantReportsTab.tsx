"use client";

import { target } from "./helpers";
import type { AssistantPanelView } from "./view";

type Props = Pick<
  AssistantPanelView,
  | "role"
  | "msg"
  | "loadReports"
  | "reports"
  | "reportsLoading"
  | "reportsLoadFailed"
>;

/** The reports this person saved. */
export function AssistantReportsTab({
  role,
  msg,
  loadReports,
  reports,
  reportsLoading,
  reportsLoadFailed,
}: Props) {
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => void loadReports()}
        className={`${target} bg-surface-fill`}
      >
        {msg("refreshReports")}
      </button>
      {reportsLoading ? (
        <p role="status">{msg("loadingReports")}</p>
      ) : reportsLoadFailed ? null : reports.length === 0 ? (
        <p className="text-label-secondary">{msg("noSavedReports")}</p>
      ) : (
        reports.map((r) => (
          <article key={r.id} className="rounded-xl bg-surface-fill p-3">
            <h3 className="font-semibold break-words">{r.title}</h3>
            <p className="text-sm text-label-secondary">
              {r.kind} · {r.status} ·{" "}
              {new Date(r.created_at).toLocaleDateString()}
            </p>
            <p className="text-xs break-words">
              {msg("receipt", { id: r.id })}
            </p>
          </article>
        ))
      )}
    </div>
  );
}
