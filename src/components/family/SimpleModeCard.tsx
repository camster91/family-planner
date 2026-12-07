"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useFeatures } from "@/components/providers/features-provider";
import {
  SIMPLE_MODE_PRESET,
  extraFeaturesOn,
  isSimpleMode,
  planPreset,
} from "@/lib/feature-presets";
import type { FamilyFeatures } from "@/lib/features";
import { useFeatureDisplayCopy } from "@/i18n/feature-display";
import { useSimpleModeText } from "@/i18n/simple-mode";

type Status =
  | { kind: "applied"; undo: Partial<FamilyFeatures> }
  | { kind: "undone" }
  | { kind: "failed" }
  | { kind: "undoFailed"; undo: Partial<FamilyFeatures> };

/**
 * Simple mode in Household settings (parents only; the page and the PATCH
 * API both refuse everyone else). Simple mode is the `essentials` setup, read
 * from the household's own feature switches, so nothing new is stored and an
 * existing household changes only when a parent confirms here. Switching in
 * shows exactly what will be hidden, sends one PATCH and offers Undo.
 */
export default function SimpleModeCard() {
  const { features, updateFeatures, canManage } = useFeatures();
  const text = useSimpleModeText();
  const display = useFeatureDisplayCopy();
  const [preview, setPreview] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status | null>(null);
  const previewHeading = React.useRef<HTMLHeadingElement>(null);
  const headingId = React.useId();
  const simple = isSimpleMode(features);
  const extras = extraFeaturesOn(features);
  const plan = planPreset(features, SIMPLE_MODE_PRESET);
  // Any stored difference (switches to hide, or simple sections to turn back
  // on, such as Meals) needs the confirmation, not only hiding.
  const hasChanges = Object.keys(plan.changes).length > 0;

  React.useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  if (canManage === false) return null;

  async function apply() {
    if (busy || Object.keys(plan.changes).length === 0) return;
    setBusy(true);
    try {
      await updateFeatures(plan.changes);
      setStatus({ kind: "applied", undo: plan.undo });
      setPreview(false);
    } catch {
      setStatus({ kind: "failed" });
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (
      busy ||
      !status ||
      (status.kind !== "applied" && status.kind !== "undoFailed")
    )
      return;
    const previous = status.undo;
    setBusy(true);
    try {
      await updateFeatures(previous);
      setStatus({ kind: "undone" });
    } catch {
      setStatus({ kind: "undoFailed", undo: previous });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby={headingId}
      className="card-apple space-y-3 p-5"
      data-testid="simple-mode-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-title-3">
          {text("title")}
        </h2>
        <span
          data-testid="simple-mode-state"
          className={`rounded-full px-3 py-1 text-footnote font-semibold ${simple ? "bg-surface-fill text-success-text" : "bg-surface-fill text-label-secondary"}`}
        >
          {simple ? text("on") : text("off")}
        </span>
      </div>
      <p className="text-subhead text-label-secondary break-words">
        {simple
          ? text("onBody")
          : extras.length > 0
            ? text("offBody", {
                list: extras.map((key) => display(key).title).join(", "),
              })
            : text("offMissing", {
                list: plan.turnOn.map((key) => display(key).title).join(", "),
              })}
      </p>
      <p className="text-footnote text-label-secondary break-words">
        {text("howTo")}
      </p>

      {preview && hasChanges && (
        <div
          role="region"
          aria-labelledby={`${headingId}-preview`}
          className="space-y-3 rounded-[var(--radius-lg)] bg-surface-fill-secondary px-4 py-4"
        >
          <h3
            id={`${headingId}-preview`}
            ref={previewHeading}
            tabIndex={-1}
            className="text-headline text-label-primary focus:outline focus:outline-[3px] focus:outline-offset-2 focus:outline-[var(--accent-text)]"
          >
            {text("previewTitle")}
          </h3>
          {plan.turnOff.length > 0 && (
            <div>
              <p className="text-subhead font-semibold text-label-primary">
                {text("previewHides")}
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-subhead text-label-secondary">
                {plan.turnOff.map((key) => (
                  <li key={key} className="break-words">
                    {display(key).title}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {plan.turnOn.length > 0 && (
            <div>
              <p className="text-subhead font-semibold text-label-primary">
                {text("previewShows")}
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-subhead text-label-secondary">
                {plan.turnOn.map((key) => (
                  <li key={key} className="break-words">
                    {display(key).title}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-footnote text-label-secondary">
            {text("previewKeeps")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-filled min-h-[44px]"
              disabled={busy}
              onClick={() => void apply()}
            >
              {busy ? text("confirming") : text("confirm")}
            </button>
            <button
              type="button"
              className="btn-secondary min-h-[44px]"
              disabled={busy}
              onClick={() => setPreview(false)}
            >
              {text("cancel")}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!simple && !preview && hasChanges && (
          <button
            type="button"
            className="btn-tinted min-h-[44px]"
            disabled={busy}
            onClick={() => {
              setStatus(null);
              setPreview(true);
            }}
          >
            {text("useSimple")}
          </button>
        )}
        <Link
          href="/dashboard/features"
          className="btn-secondary inline-flex min-h-[44px] items-center gap-1"
        >
          {text("showMore")}
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      <div role="status" className="empty:hidden">
        {status && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-lg)] bg-surface-fill px-4 py-2">
            <span className="min-w-0 text-subhead text-label-primary break-words">
              {text(status.kind)}
            </span>
            {(status.kind === "applied" || status.kind === "undoFailed") && (
              <button
                type="button"
                className="btn-secondary min-h-[44px]"
                disabled={busy}
                onClick={() => void undo()}
              >
                {text("undo")}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
