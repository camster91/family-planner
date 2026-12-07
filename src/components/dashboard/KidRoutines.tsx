"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { RoutineIcon } from "@/components/chores/RoutineIcon";
import {
  suggestRoutineIconForTitle,
  type RoutineGroup,
} from "@/lib/routine-icons";
import { ReadAloudButton } from "@/components/ui/read-aloud-button";
import { useKidHomeText } from "@/i18n/kid-home";
import { OwnPreparationNote } from "@/components/calendar/preparation/OwnPreparationNote";
import type { OwnPreparationContext } from "@/lib/event-preparation/discovery";

export interface RoutineStep {
  id: string;
  title: string;
  status: string;
  verified_notes?: string | null;
  icon?: string | null;
  routine?: string | null;
  routine_order?: number | null;
}

export interface KidRoutinesProps {
  preparationContext?: OwnPreparationContext;
  /** Today's routines, already grouped and ordered (`groupByRoutine`). */
  routines: RoutineGroup<RoutineStep>[];
  /** Chores ticked on this page and not yet undone. */
  tickedIds: ReadonlySet<string>;
  /** Ticked offline and waiting to sync (#162): "Saved, will sync". */
  savedIds?: ReadonlySet<string>;
  onComplete: (choreId: string) => void;
}

type StepState = "todo" | "next" | "waiting" | "checked";

function baseDone(status: string) {
  return status === "completed" || status === "verified";
}

/**
 * Picture routines on the kid home (#272). Each routine is an ordered list of
 * big picture cards. Pre-reader friendly: the one next step across all of
 * today's routines is outlined, raised and marked with an arrow badge and the
 * word "Next", so a child who cannot read yet still knows what to do; a done
 * step shows a large tick and the word "Done" (never colour alone). One tap
 * completes a step through the kid home's usual flow (Undo toast, a parent
 * checks it).
 */
export default function KidRoutines({
  routines,
  tickedIds,
  savedIds,
  onComplete,
  preparationContext = {},
}: KidRoutinesProps) {
  const kidHomeText = useKidHomeText();
  // Routine names are free text, so headings get ids from position, not name:
  // "After school" and "After-school" (or two non-Latin names) stay distinct.
  const idPrefix = React.useId();
  const stateOf = (step: RoutineStep): Exclude<StepState, "next"> => {
    if (step.status === "verified") return "checked";
    if (baseDone(step.status) || tickedIds.has(step.id)) return "waiting";
    return "todo";
  };

  // The single next step: the first open step of the first routine (in day
  // order) that still has one.
  let nextId: string | null = null;
  for (const r of routines) {
    const open = r.steps.find((s) => stateOf(s) === "todo");
    if (open) {
      nextId = open.id;
      break;
    }
  }

  return (
    <div className="space-y-6" data-testid="kid-routines">
      {routines.map((routine, routineIndex) => {
        const total = routine.steps.length;
        const doneCount = routine.steps.filter(
          (s) => stateOf(s) !== "todo",
        ).length;
        const allDone = doneCount === total;
        const headingId = `${idPrefix}-routine-${routineIndex}`;
        return (
          <section
            key={routine.name}
            aria-labelledby={headingId}
            data-testid="kid-routine"
          >
            <div className="flex items-baseline justify-between gap-3 mb-2 px-1">
              <h2
                id={headingId}
                className="text-title-2 font-semibold text-label-primary break-words min-w-0"
              >
                {routine.name}
              </h2>
              <p
                className="text-subhead text-label-secondary shrink-0"
                data-testid="routine-progress"
              >
                {allDone
                  ? kidHomeText("allDone")
                  : kidHomeText("progressDone", {
                      done: doneCount,
                      total,
                    })}
              </p>
            </div>
            <progress
              aria-label={kidHomeText("progressLabel", { name: routine.name })}
              value={doneCount}
              max={total}
              className="mb-5 h-1.5 w-full appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-[var(--surface-fill)] [&::-webkit-progress-value]:bg-[var(--accent-fill)] [&::-moz-progress-bar]:bg-[var(--accent-fill)]"
            />
            <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {routine.steps.map((step, i) => {
                const base = stateOf(step);
                const state: StepState = step.id === nextId ? "next" : base;
                const done = state === "waiting" || state === "checked";
                const saved =
                  state === "waiting" &&
                  !baseDone(step.status) &&
                  !!savedIds?.has(step.id);
                const rejection = !done ? step.verified_notes?.trim() : null;
                // The spoken name keeps the card's visible words in their
                // visible order ("Next", title, retry note, done state) and
                // adds the position last (WCAG 2.5.3 Label in Name).
                const spoken = [
                  state === "next"
                    ? `${kidHomeText("next")}: ${step.title}`
                    : step.title,
                  rejection
                    ? `${kidHomeText("haveAnotherGo")}: ${rejection}`
                    : null,
                  saved
                    ? kidHomeText("savedWillSync")
                    : state === "waiting"
                    ? kidHomeText("doneWaiting")
                    : state === "checked"
                      ? kidHomeText("doneChecked")
                      : null,
                  kidHomeText("stepOf", { step: i + 1, total }),
                ]
                  .filter(Boolean)
                  .join(", ");
                return (
                  // A column, so the step card grows to fill the row and the
                  // read-aloud button below it stays inside this cell. (With
                  // `h-full` the card took the whole row height and pushed the
                  // button into the next row, under the cards there.)
                  <li key={step.id} className="flex min-w-0 flex-col">
                    <button
                      type="button"
                      onClick={() => onComplete(step.id)}
                      disabled={done}
                      aria-label={spoken}
                      aria-current={state === "next" ? "step" : undefined}
                      data-testid="routine-step"
                      data-state={state}
                      data-sync-state={saved ? "pending" : undefined}
                      className={cn(
                        "relative flex w-full flex-1 min-h-[168px] flex-col items-center justify-start gap-2 rounded-[var(--radius-lg,16px)] border-2 px-2 pb-3 pt-4 text-center transition-colors duration-200 motion-reduce:transition-none",
                        "focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]",
                        state === "next" &&
                          "border-[var(--accent)] bg-[var(--accent-tint)] ring-2 ring-[var(--accent-tint)] active:bg-[var(--surface-fill-secondary)]",
                        state === "todo" &&
                          "border-[var(--surface-separator)] bg-[var(--surface-elevated)] active:bg-[var(--surface-fill-secondary)]",
                        done &&
                          "border-[var(--success)] bg-[var(--success-tint)]",
                      )}
                    >
                      {state === "next" && (
                        <span
                          className="absolute -top-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full bg-[var(--accent-fill)] px-3 py-0.5 text-footnote font-semibold text-white shadow"
                          aria-hidden
                        >
                          <svg
                            viewBox="0 0 12 12"
                            className="h-3 w-3"
                            fill="currentColor"
                            aria-hidden
                          >
                            <path d="M6 11 1 5h3V1h4v4h3z" />
                          </svg>
                          {kidHomeText("next")}
                        </span>
                      )}
                      {/* Spaces between the text parts keep the visible words
                          separate for Label in Name checks; whitespace between
                          flex items does not render. */}{" "}
                      <span className="relative" aria-hidden>
                        <RoutineIcon
                          icon={
                            step.icon ?? suggestRoutineIconForTitle(step.title)
                          }
                          className={cn(
                            "h-24 w-24",
                            state === "next"
                              ? "text-[var(--accent)]"
                              : done
                                ? "text-label-secondary"
                                : "text-label-primary",
                          )}
                        />
                        {done && (
                          <span className="absolute -bottom-1 -right-2 flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-success text-white shadow">
                            <Check className="h-6 w-6" strokeWidth={3} />
                          </span>
                        )}
                      </span>
                      <span
                        id={`${headingId}-step-${i}`}
                        className={cn(
                          "text-body font-semibold leading-tight break-words max-w-full text-label-primary",
                        )}
                        aria-hidden
                      >
                        {step.title}
                      </span>{" "}
                      {rejection && (
                        <span
                          className="text-footnote text-label-secondary [overflow-wrap:anywhere]"
                          aria-hidden
                        >
                          <span className="block font-semibold">
                            {kidHomeText("haveAnotherGo")}
                          </span>{" "}
                          <span className="block">{rejection}</span>
                        </span>
                      )}{" "}
                      {done && (
                        <span
                          className="text-footnote font-semibold text-label-primary"
                          aria-hidden
                        >
                          <span className="block">{kidHomeText("done")}</span>{" "}
                          <span className="block mt-1 text-[12px] font-medium text-label-secondary">
                            {saved
                              ? kidHomeText("savedWillSync")
                              : state === "waiting"
                              ? kidHomeText("waitingForParent")
                              : kidHomeText("checkedByParent")}
                          </span>
                        </span>
                      )}
                    </button>
                    <div className="mt-1 flex justify-center">
                      <ReadAloudButton
                        text={step.title}
                        label={kidHomeText("readAloud")}
                        describedBy={`${headingId}-step-${i}`}
                      />
                    </div>
                    {preparationContext[step.id] && (
                      <OwnPreparationNote
                        title={preparationContext[step.id].eventTitle}
                      />
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
