"use client";
import * as React from "react";
import { useChoreOverviewText } from "@/i18n/chore-overview";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useProfileSetupText } from "@/i18n/profile-setup";

// Reassign dialog: the shared Dialog gives it role="dialog", a label,
// Escape to close and focus kept inside.
export function ReassignModal({
  familyMembers,
  onConfirm,
  onCancel,
}: {
  familyMembers: { id: string; name: string; role: string }[];
  onConfirm: (assigneeId: string) => void;
  onCancel: () => void;
}) {
  const overviewText = useChoreOverviewText();
  const profileText = useProfileSetupText();
  const [selectedId, setSelectedId] = React.useState("");
  return (
    <Dialog
      open
      onClose={onCancel}
      title={overviewText("reassignTitle")}
      closeLabel={overviewText("close")}
      testId="reassign-dialog"
    >
      <div
        role="group"
        aria-label={overviewText("assignTo")}
        className="space-y-2 max-h-60 overflow-y-auto"
      >
        {familyMembers.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={selectedId === m.id}
            onClick={() => setSelectedId(m.id)}
            className={cn(
              "w-full flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg text-left",
              "transition-colors duration-150",
              selectedId === m.id
                ? "bg-[var(--accent-fill)] text-white"
                : "active:bg-[var(--surface-fill-secondary)] text-label-primary",
            )}
          >
            <div
              aria-hidden="true"
              className={cn(
                "w-7 h-7 shrink-0 rounded-full bg-[var(--surface-fill-secondary)] flex items-center justify-center text-footnote font-medium",
                selectedId === m.id ? "text-inherit" : "text-label-secondary",
              )}
            >
              {m.name[0].toUpperCase()}
            </div>
            <span className="min-w-0 flex-1 text-body [overflow-wrap:anywhere]">
              {m.name}
            </span>
            <span
              className={cn(
                "ml-auto max-w-[45%] shrink-0 text-right text-footnote [overflow-wrap:anywhere]",
                selectedId === m.id ? "text-inherit" : "text-label-tertiary",
              )}
            >
              {m.role === "parent"
                ? profileText("roleParent")
                : m.role === "teen"
                  ? profileText("roleTeen")
                  : m.role === "child"
                    ? profileText("roleChild")
                    : m.role}
            </span>
          </button>
        ))}
      </div>
      <div className="mt-4 flex gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2.5 min-h-[44px] rounded-xl text-body font-medium text-label-secondary active:bg-[var(--surface-fill-secondary)] transition-colors"
        >
          {overviewText("cancel")}
        </button>
        <button
          type="button"
          onClick={() => selectedId && onConfirm(selectedId)}
          disabled={!selectedId}
          className="flex-1 py-2.5 min-h-[44px] rounded-xl text-body font-medium bg-[var(--accent-fill)] text-white disabled:opacity-40 active:scale-95 transition-all"
        >
          {overviewText("confirm")}
        </button>
      </div>
    </Dialog>
  );
}
