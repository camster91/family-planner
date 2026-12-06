"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, ListChecks, Plus, X } from "lucide-react";
import { useOnboardingText, type OnboardingMessage } from "@/i18n/onboarding";
import { readHouseholdProfilesResponse } from "@/lib/household-profile-types";
import { newIdempotencyKey, IDEMPOTENCY_HEADER } from "@/lib/idempotency-key";
import { usePendingFormNavigationController } from "@/components/layout/pending-form-navigation";
import {
  FIRST_CHORE_COUNT,
  FIRST_CHORE_SUGGESTIONS,
  MAX_FIRST_CHORES,
  chorePeople,
  defaultAssignee,
  firstChoreBody,
  isCreatedChore,
  localDay,
  type ChorePerson,
  type ProfileChoreSupport,
} from "./first-chores";

type RowStatus = "draft" | "saving" | "added" | "failed";

type Row = {
  id: number;
  title: string;
  who: string;
  status: RowStatus;
  /** Kept across retries of the same draft, so a lost reply never makes two chores. */
  key: string;
};

type PeopleState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; people: ChorePerson[]; support: ProfileChoreSupport };

type Props = {
  onDone: () => void;
  onSkip: () => void;
};

async function readJson(input: string): Promise<{ ok: boolean; payload: unknown }> {
  const response = await fetch(input, { cache: "no-store" });
  const payload: unknown = await response.json().catch(() => null);
  return { ok: response.ok, payload };
}

/**
 * First run, step 3: three daily chores, each given to someone in the
 * household. Starts from three ideas, taking turns across the children.
 */
export function FirstChoresStep({ onDone, onSkip }: Props) {
  const text = useOnboardingText();
  const headingId = useId();
  const [people, setPeople] = useState<PeopleState>({ status: "loading" });
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const nextId = useRef(0);
  usePendingFormNavigationController(saving);

  const suggestionTitle = useCallback(
    (key: string) => text(`suggestion_${key}` as OnboardingMessage),
    [text],
  );

  const newRow = useCallback(
    (title: string, who: string): Row => ({
      id: nextId.current++,
      title,
      who,
      status: "draft",
      key: newIdempotencyKey(),
    }),
    [],
  );

  const loadPeople = useCallback(async () => {
    setPeople({ status: "loading" });
    try {
      const [members, profiles] = await Promise.all([
        readJson("/api/family/members"),
        // 409 here means shared-screen profiles are off: no profiles, not an error.
        readJson("/api/family/profiles").catch(() => ({ ok: false, payload: null })),
      ]);
      if (!members.ok) {
        setPeople({ status: "error" });
        return;
      }
      const profileResponse = profiles.ok ? readHouseholdProfilesResponse(profiles.payload) : null;
      const support: ProfileChoreSupport = {
        chores: profileResponse?.profileChoreSupported === true,
        recurrence: profileResponse?.profileChoreRecurrenceSupported === true,
      };
      const list = chorePeople(
        (members.payload as { members?: unknown } | null)?.members,
        profileResponse?.profiles ?? [],
        support,
      );
      if (list.length === 0) {
        setPeople({ status: "error" });
        return;
      }
      setPeople({ status: "ready", people: list, support });
      setRows((current) =>
        current.length > 0
          ? current
          : FIRST_CHORE_SUGGESTIONS.slice(0, FIRST_CHORE_COUNT).map((key, index) =>
              newRow(suggestionTitle(key), defaultAssignee(list, index)),
            ),
      );
    } catch {
      setPeople({ status: "error" });
    }
  }, [newRow, suggestionTitle]);

  useEffect(() => {
    void loadPeople();
  }, [loadPeople]);

  const editRow = (id: number, change: Partial<Pick<Row, "title" | "who">>) => {
    setRows((current) =>
      current.map((row) =>
        row.id === id && row.status !== "added" && row.status !== "saving"
          ? // A changed draft is a different chore: it gets its own key.
            { ...row, ...change, status: "draft", key: newIdempotencyKey() }
          : row,
      ),
    );
  };

  const ready = people.status === "ready" ? people : null;
  const pending = rows.filter((row) => row.status !== "added" && row.title.trim());
  const addedCount = rows.filter((row) => row.status === "added").length;
  const usedTitles = new Set(rows.map((row) => row.title.trim().toLowerCase()));
  const ideas = FIRST_CHORE_SUGGESTIONS.map((key) => suggestionTitle(key)).filter(
    (title) => !usedTitles.has(title.toLowerCase()),
  );

  const roomForIdea =
    rows.length < MAX_FIRST_CHORES || rows.some((row) => row.status !== "added" && !row.title.trim());

  const addIdea = (title: string) => {
    if (!ready) return;
    setRows((current) => {
      const blank = current.find((row) => row.status !== "added" && !row.title.trim());
      if (blank) {
        return current.map((row) =>
          row.id === blank.id ? { ...row, title, status: "draft", key: newIdempotencyKey() } : row,
        );
      }
      if (current.length >= MAX_FIRST_CHORES) return current;
      return [...current, newRow(title, defaultAssignee(ready.people, current.length))];
    });
  };

  async function save() {
    if (!ready || savingRef.current || pending.length === 0) return;
    savingRef.current = true;
    setSaving(true);
    const day = localDay(new Date());
    let allAdded = true;
    // One at a time: a household's first chores, and each keeps its own key.
    for (const row of pending) {
      setRows((current) => current.map((r) => (r.id === row.id ? { ...r, status: "saving" } : r)));
      const person = ready.people.find((p) => p.key === row.who);
      const body = firstChoreBody(row.title, person, ready.support, day);
      let added = false;
      if (body) {
        try {
          const response = await fetch("/api/chores/create", {
            method: "POST",
            headers: { "Content-Type": "application/json", [IDEMPOTENCY_HEADER]: row.key },
            body: JSON.stringify(body),
          });
          const payload: unknown = await response.json().catch(() => null);
          added = response.ok && isCreatedChore(payload);
        } catch {
          added = false;
        }
      }
      if (!added) allAdded = false;
      setRows((current) =>
        current.map((r) => (r.id === row.id ? { ...r, status: added ? "added" : "failed" } : r)),
      );
    }
    savingRef.current = false;
    setSaving(false);
    if (allAdded) onDone();
  }

  const saveLabel =
    pending.length === 1
      ? text("choreSaveOne")
      : text("choreSaveMany", { count: pending.length });

  return (
    <section aria-labelledby={headingId} className="space-y-6" data-testid="first-chores">
      <div className="text-center">
        <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-2xl bg-[var(--accent-tint)]">
          <ListChecks className="h-10 w-10 text-primary" aria-hidden="true" />
        </div>
        <h2 id={headingId} className="text-2xl font-bold text-foreground">
          {text("choresTitle")}
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-muted-foreground">{text("choresDescription")}</p>
      </div>

      {people.status === "loading" && (
        <p role="status" className="text-center text-sm text-muted-foreground">
          {text("choresPeopleLoading")}
        </p>
      )}
      {people.status === "error" && (
        <div role="alert" className="flex flex-col items-center gap-3 text-sm text-danger-text">
          <span>{text("choresPeopleError")}</span>
          <button type="button" className="btn-secondary min-h-[44px] px-4" onClick={() => void loadPeople()}>
            {text("retry")}
          </button>
        </div>
      )}

      {ready && (
        <>
          <ol className="mx-auto max-w-xl space-y-3">
            {rows.map((row, index) => {
              const number = index + 1;
              const locked = row.status === "added" || row.status === "saving" || saving;
              return (
                <li
                  key={row.id}
                  data-testid="first-chore-row"
                  data-status={row.status}
                  className="rounded-2xl border border-[var(--surface-separator)] bg-card p-3"
                >
                  {/* Phone: the title and its remove button on one line, who below. */}
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_11rem_auto]">
                    <label className="sr-only" htmlFor={`first-chore-${row.id}`}>
                      {text("choreTitleLabel", { number })}
                    </label>
                    <input
                      id={`first-chore-${row.id}`}
                      type="text"
                      value={row.title}
                      maxLength={200}
                      disabled={locked}
                      placeholder={text("choresEmpty")}
                      onChange={(event) => editRow(row.id, { title: event.target.value })}
                      className="input-apple col-start-1 row-start-1 min-h-[44px] min-w-0"
                    />
                    <label className="sr-only" htmlFor={`first-chore-who-${row.id}`}>
                      {text("choreWhoLabel", { number })}
                    </label>
                    <select
                      id={`first-chore-who-${row.id}`}
                      value={row.who}
                      disabled={locked}
                      onChange={(event) => editRow(row.id, { who: event.target.value })}
                      className="input-apple col-start-1 row-start-2 min-h-[44px] min-w-0 sm:col-start-2 sm:row-start-1"
                    >
                      {ready.people.map((person) => (
                        <option key={person.key} value={person.key}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                    {row.status === "added" ? (
                      <span className="col-start-2 row-start-1 inline-flex min-h-[44px] items-center gap-1 px-2 text-sm font-medium text-success-text sm:col-start-3">
                        <Check className="h-4 w-4" aria-hidden="true" />
                        {text("choreAdded")}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => setRows((current) => current.filter((r) => r.id !== row.id))}
                        aria-label={text("choreRemove", { number })}
                        className="btn-plain col-start-2 row-start-1 inline-flex min-h-[44px] min-w-[44px] items-center justify-center sm:col-start-3"
                      >
                        <X className="h-5 w-5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {row.status === "failed" && (
                    <p role="alert" className="mt-2 text-sm text-danger-text">
                      {text("choreFailed")}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>

          <div className="mx-auto max-w-xl space-y-2">
            {ideas.length > 0 && (
              <div>
                <p className="mb-2 text-sm font-medium text-label-secondary">{text("choreIdeas")}</p>
                <div className="flex flex-wrap gap-2">
                  {ideas.slice(0, 5).map((title) => (
                    <button
                      key={title}
                      type="button"
                      disabled={saving || !roomForIdea}
                      onClick={() => addIdea(title)}
                      className="min-h-[44px] rounded-full border border-[var(--surface-separator)] bg-card px-4 text-sm text-foreground hover:bg-[var(--surface-fill)] disabled:opacity-50"
                    >
                      {title}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {rows.length < MAX_FIRST_CHORES && (
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  setRows((current) => [...current, newRow("", defaultAssignee(ready.people, current.length))])
                }
                className="btn-plain inline-flex min-h-[44px] items-center gap-2 px-2"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {text("choreAddRow")}
              </button>
            )}
          </div>
        </>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
        {ready && pending.length > 0 && (
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            aria-busy={saving || undefined}
            className="btn-filled inline-flex min-h-[44px] items-center justify-center sm:min-w-[180px]"
          >
            {saving ? text("choreSaving") : saveLabel}
          </button>
        )}
        {ready && pending.length === 0 && addedCount > 0 ? (
          <button
            type="button"
            onClick={onDone}
            className="btn-filled inline-flex min-h-[44px] items-center justify-center sm:min-w-[180px]"
          >
            {text("next")}
          </button>
        ) : (
          <button
            type="button"
            onClick={onSkip}
            disabled={saving}
            className="btn-secondary inline-flex min-h-[44px] items-center justify-center sm:min-w-[160px]"
          >
            {addedCount > 0 ? text("next") : text("skipForNow")}
          </button>
        )}
      </div>
    </section>
  );
}
