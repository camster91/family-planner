/**
 * First-run "three chores" step: who can be given a chore, which suggestions
 * start the list, and the exact body each chore is created with. Pure and
 * browser-safe, so the step component stays small and this stays testable.
 *
 * Two kinds of people can take a chore (docs/product/HOUSEHOLD_ONBOARDING.md):
 * members with a login (`assigned_to`, the ordinary chore body) and name-only
 * household profiles (protocol 2 with `selection.memberId`, which the server
 * only accepts while its profile-chore gate is on).
 */

export type ChoreRole = "parent" | "teen" | "child";

export type ChorePerson = {
  /** `u:<userId>` for a login member, `p:<profileId>` for a name-only profile. */
  key: string;
  kind: "account" | "profile";
  id: string;
  name: string;
  role: ChoreRole;
};

export type ProfileChoreSupport = {
  /** The server takes chores for name-only profiles at all. */
  chores: boolean;
  /** ...and repeating ones (otherwise only one-off chores). */
  recurrence: boolean;
};

/** Suggestion keys, in the order they are offered. Titles live in i18n. */
export const FIRST_CHORE_SUGGESTIONS = [
  "makeBed",
  "tidyRoom",
  "setTable",
  "feedPet",
  "dishes",
  "trash",
  "laundry",
  "homework",
] as const;

export type FirstChoreSuggestion = (typeof FIRST_CHORE_SUGGESTIONS)[number];

export const FIRST_CHORE_COUNT = 3;
export const MAX_FIRST_CHORES = 6;

function readRole(value: unknown): ChoreRole | null {
  return value === "parent" || value === "teen" || value === "child"
    ? value
    : null;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Everyone a chore can go to, children first (they get most chores), then
 * teens, then parents; within a role, in the order the server listed them.
 * Profiles are left out when the server does not take profile chores.
 */
export function chorePeople(
  members: unknown,
  profiles: readonly { id: string; name: string; role: string; archived_at: string | null }[],
  support: ProfileChoreSupport,
): ChorePerson[] {
  const people: ChorePerson[] = [];
  if (Array.isArray(members)) {
    for (const member of members) {
      if (!member || typeof member !== "object") continue;
      const { id, name, role } = member as { id?: unknown; name?: unknown; role?: unknown };
      const parsedRole = readRole(role);
      if (!nonEmpty(id) || !nonEmpty(name) || !parsedRole) continue;
      people.push({ key: `u:${id}`, kind: "account", id, name: name.trim(), role: parsedRole });
    }
  }
  if (support.chores) {
    for (const profile of profiles) {
      const parsedRole = readRole(profile.role);
      if (profile.archived_at || !parsedRole || !nonEmpty(profile.name)) continue;
      people.push({
        key: `p:${profile.id}`,
        kind: "profile",
        id: profile.id,
        name: profile.name.trim(),
        role: parsedRole,
      });
    }
  }
  const order: Record<ChoreRole, number> = { child: 0, teen: 1, parent: 2 };
  return people
    .map((person, index) => ({ person, index }))
    .sort((a, b) => order[a.person.role] - order[b.person.role] || a.index - b.index)
    .map(({ person }) => person);
}

/**
 * Who the n-th starting chore goes to: take turns across the children and
 * teens; with none yet, everything goes to the first person (the parent).
 */
export function defaultAssignee(people: readonly ChorePerson[], index: number): string {
  const kids = people.filter((person) => person.role !== "parent");
  const pool = kids.length > 0 ? kids : people;
  if (pool.length === 0) return "";
  return pool[index % pool.length].key;
}

/** Today as YYYY-MM-DD in the browser's own time zone. */
export function localDay(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * The POST /api/chores/create body for one starting chore. Every starting
 * chore repeats daily from today, except for a profile when the server takes
 * only one-off profile chores. Returns null when the person is unknown.
 */
export function firstChoreBody(
  title: string,
  person: ChorePerson | undefined,
  support: ProfileChoreSupport,
  day: string,
): Record<string, unknown> | null {
  const trimmed = title.trim();
  if (!person || !trimmed) return null;
  const common = {
    title: trimmed.slice(0, 200),
    description: null,
    points: 10,
    due_date: day,
    difficulty: "easy" as const,
    photo_url: null,
  };
  if (person.kind === "account") {
    return { ...common, assigned_to: person.id, frequency: "daily" };
  }
  return {
    protocol: 2,
    selection: { memberId: person.id },
    ...common,
    frequency: support.recurrence ? "daily" : "once",
    weekly_days: [],
  };
}

/** A created chore came back: `{ chore: { id } }` with a non-empty id. */
export function isCreatedChore(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const chore = (payload as { chore?: unknown }).chore;
  return !!chore && typeof chore === "object" && nonEmpty((chore as { id?: unknown }).id);
}

/**
 * What one create reply proves. Only a refusal of the request itself (a 4xx
 * other than timeout, conflict or rate limit) shows the chore was not made;
 * a lost reply, a server error or an unreadable 2xx may hide one that was.
 * `status` null: no reply at all.
 */
export function choreOutcome(status: number | null, payload: unknown): "added" | "failed" | "uncertain" {
  if (status === null) return "uncertain";
  if (status >= 200 && status < 300) return isCreatedChore(payload) ? "added" : "uncertain";
  if (status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) return "failed";
  return "uncertain";
}

export type StoredChoreRow = {
  title: string;
  who: string;
  status: "draft" | "added" | "failed" | "uncertain";
  key: string;
};

const KEY_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Rows kept for this tab, so a reload of the chores step shows what was
 * already added and retries an unconfirmed chore with its own key, instead
 * of offering the ideas again. A row that was mid-save is unconfirmed.
 */
export function readStoredChoreRows(raw: string | null): StoredChoreRow[] | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FIRST_CHORES) return null;
  const rows: StoredChoreRow[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { title, who, status, key } = item as Record<string, unknown>;
    if (typeof title !== "string" || typeof who !== "string" || typeof key !== "string" || !KEY_SHAPE.test(key)) {
      return null;
    }
    const kept =
      status === "saving" ? "uncertain" : status === "draft" || status === "added" || status === "failed" || status === "uncertain" ? status : null;
    if (!kept) return null;
    rows.push({ title: title.slice(0, 200), who, status: kept, key });
  }
  return rows;
}

export function firstChoresStorageKey(scope: string): string {
  return `fp:first-run-chores:${scope}`;
}
