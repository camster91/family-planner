"use client";
import { formatDateTime } from "@/lib/date-time-format";
import { WeeklyDaysPicker } from "@/components/chores/WeeklyDaysPicker";
import { assistantDestinationLabels } from "@/i18n/assistant";
import { target } from "./helpers";
import type { AssistantPanelView } from "./view";

type Props = Pick<
  AssistantPanelView,
  | "role"
  | "sourceProof"
  | "setAction"
  | "msg"
  | "chosenSubject"
  | "profileRecurrencePaused"
  | "t"
  | "locale"
  | "busy"
  | "todayExpired"
  | "targets"
  | "selected"
  | "setSelected"
  | "deleteConfirm"
  | "setDeleteConfirm"
  | "setChoiceLoadFailed"
  | "selectRemovalTarget"
  | "confirm"
> & {
  /** Only rendered while set, so never null here. */
  action: NonNullable<AssistantPanelView["action"]>;
};

/** The proposed action, editable, with explicit confirm/cancel. */
export function ActionProposalReview({
  role,
  sourceProof,
  action,
  setAction,
  msg,
  chosenSubject,
  profileRecurrencePaused,
  t,
  locale,
  busy,
  todayExpired,
  targets,
  selected,
  setSelected,
  deleteConfirm,
  setDeleteConfirm,
  setChoiceLoadFailed,
  selectRemovalTarget,
  confirm,
}: Props) {
  return (
    <section
      aria-label={msg("reviewProposed")}
      className="rounded-2xl border border-[var(--surface-separator)] bg-surface-fill p-4 space-y-3"
    >
      <h3 className="font-semibold">
        {msg("reviewBefore", {
          verb: action.kind.endsWith("_delete")
            ? msg("removing")
            : msg("continuing"),
        })}
      </h3>
      {"title" in action && !action.kind.endsWith("_delete") && (
        <label className="block">
          {msg("titleItem")}
          <input
            disabled={busy}
            aria-label={msg("proposedTitle")}
            value={action.title}
            maxLength={200}
            onChange={(e) =>
              setAction({ ...action, title: e.target.value })
            }
            className="input-apple mt-1 w-full"
          />
        </label>
      )}
      {action.kind === "chore_create" && (
        <fieldset disabled={busy} className="space-y-3">
          <label className="block">
            {msg("whoDoesIt")}
            <select
              aria-label={msg("choreAssignee")}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              className="input-apple w-full min-h-[44px]"
            >
              <option value="">{msg("chooseMember")}</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.subject?.kind === "profile"
                    ? ` · ${msg("emailFreeProfile")}`
                    : ""}
                </option>
              ))}
            </select>
          </label>
          {chosenSubject?.kind === "profile" && (
            <p role="status" className="text-sm text-label-secondary">
              {msg("profileAssignmentDescription")}
            </p>
          )}
          <label className="block">
            {msg("repeats")}
            <select
              aria-label={msg("choreFrequency")}
              value={action.frequency}
              onChange={(e) =>
                setAction({
                  ...action,
                  frequency: e.target
                    .value as typeof action.frequency,
                })
              }
              className="input-apple min-h-[44px] w-full"
            >
              <option value="once">{msg("once")}</option>
              <option
                value="daily"
                disabled={profileRecurrencePaused}
              >
                {msg("daily")}
              </option>
              <option
                value="weekly"
                disabled={profileRecurrencePaused}
              >
                {msg("weekly")}
              </option>
              <option
                value="monthly"
                disabled={profileRecurrencePaused}
              >
                {msg("monthly")}
              </option>
            </select>
          </label>
          {profileRecurrencePaused && action.frequency !== "once" && (
            <p role="status" className="text-sm text-label-secondary">
              {msg("profileRecurrenceUnavailable")}
            </p>
          )}
          {action.frequency === "weekly" ? (
            <WeeklyDaysPicker
              days={action.weekdays}
              copy={{
                legend: msg("repeatOn"),
                hint: msg("weeklyHint"),
                weekdays: {
                  0: msg("sunday"),
                  1: msg("monday"),
                  2: msg("tuesday"),
                  3: msg("wednesday"),
                  4: msg("thursday"),
                  5: msg("friday"),
                  6: msg("saturday"),
                },
              }}
              onChange={(weekdays) =>
                setAction({ ...action, weekdays })
              }
            />
          ) : (
            <label className="block">
              {msg("date")}
              <input
                type="date"
                aria-label={msg("choreDate")}
                value={action.date ?? ""}
                onChange={(e) =>
                  setAction({ ...action, date: e.target.value })
                }
                className="input-apple w-full"
              />
            </label>
          )}
          <p className="text-sm text-label-secondary">
            {msg("pointsDetails", {
              points: action.points,
              difficulty: action.difficulty,
              guidance: msg("choreGuidance"),
            })}
          </p>
        </fieldset>
      )}
      {action.kind === "list_create" && (
        <p>{msg("listType", { type: action.type })}</p>
      )}
      {action.kind === "note_create" && (
        <label className="block">
          {msg("note")}
          <textarea
            disabled={busy}
            aria-label={msg("proposedNote")}
            value={action.body}
            onChange={(e) =>
              setAction({ ...action, body: e.target.value })
            }
            className="input-apple mt-1 w-full"
          />
        </label>
      )}
      {action.kind === "event_create" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            {msg("start")}
            <input
              disabled={busy}
              type="datetime-local"
              aria-label={msg("proposedStart")}
              value={action.start}
              onChange={(e) =>
                setAction({ ...action, start: e.target.value })
              }
              className="input-apple w-full"
            />
          </label>
          <label>
            {msg("end")}
            <input
              disabled={busy}
              type="datetime-local"
              aria-label={msg("proposedEnd")}
              value={action.end}
              onChange={(e) =>
                setAction({ ...action, end: e.target.value })
              }
              className="input-apple w-full"
            />
          </label>
          <p className="text-sm text-label-secondary sm:col-span-2">
            {msg("eventTimeZoneLocation", {
              location: action.location || msg("none"),
            })}
          </p>
        </div>
      )}
      {action.kind === "grocery_add" && (
        <p className="text-sm">{msg("groceryInfo")}</p>
      )}
      {action.kind.endsWith("_delete") && (
        <>
          <label className="block">
            {msg("chooseExactItem")}
            <select
              disabled={busy}
              aria-label={msg("itemToRemove")}
              value={selected}
              onChange={(e) =>
                void selectRemovalTarget(e.target.value)
              }
              className="input-apple min-h-[44px] w-full"
            >
              <option value="">{msg("chooseItem")}</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.detail
                    ? ` · ${formatDateTime(t.detail)}`
                    : ""}
                  {t.context ? ` · ${t.context}` : ""}
                </option>
              ))}
            </select>
          </label>
          <p className="text-sm text-label-secondary">
            {msg("deletionInfo")}
          </p>
          {sourceProof &&
            selected &&
            targets.find((t) => t.id === selected)?.proof && (
              <div
                role="status"
                className="rounded-xl bg-surface-fill p-3 text-sm [overflow-wrap:anywhere]"
              >
                <p className="font-semibold">
                  {targets.find((t) => t.id === selected)?.title}
                </p>
                <p>
                  {targets.find((t) => t.id === selected)?.context}
                </p>
                {targets.find((t) => t.id === selected)?.itemCount !==
                  undefined && (
                  <p>
                    {msg("deleteListItemCount", {
                      count: targets.find((t) => t.id === selected)!
                        .itemCount!,
                    })}
                  </p>
                )}
                <p>{msg("deleteTargetReviewed")}</p>
              </div>
            )}
          {selected &&
            (!sourceProof ||
              targets.find((t) => t.id === selected)?.proof) && (
              <label className="flex min-h-[44px] items-center gap-3">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.checked)}
                />
                {msg("confirmRemoving", {
                  title:
                    targets.find((t) => t.id === selected)?.title ??
                    "",
                })}
              </label>
            )}
        </>
      )}
      {action.kind === "open" && (
        <p>
          {msg("open", {
            destination:
              assistantDestinationLabels[locale][action.destination],
          })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={
            busy ||
            todayExpired ||
            (action.kind === "chore_create" &&
              (!selected ||
                (profileRecurrencePaused &&
                  action.frequency !== "once") ||
                (action.frequency === "weekly"
                  ? !action.weekdays.length
                  : !action.date))) ||
            (action.kind.endsWith("_delete") &&
              (!selected ||
                !deleteConfirm ||
                (Boolean(sourceProof) &&
                  !targets.find((t) => t.id === selected)?.proof)))
          }
          onClick={() => void confirm()}
          className={`${target} bg-[var(--accent-fill)] text-white`}
        >
          {action.kind.endsWith("_delete")
            ? msg("removeSelected")
            : action.kind === "open"
              ? msg("openSection")
              : msg("confirmSave")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setAction(null);
            setChoiceLoadFailed(false);
            setDeleteConfirm(false);
          }}
          className={`${target} bg-surface-fill`}
        >
          {msg("cancelProposal")}
        </button>
      </div>
    </section>
  );
}
