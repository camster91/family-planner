"use client";

import * as React from "react";
import { canonicalBodySignature } from "@/lib/request-signature";
import {
  defaultPersonalLayout,
  normalizePersonalLayout,
  type PersonalLayout,
  type TodayLayout,
} from "@/lib/personal-layout";
import {
  parseDisplaySnapshot,
  type DisplaySnapshot,
} from "@/lib/display-preferences-snapshot-shape";

type SyncState = "loading" | "ready" | "error" | "unsupported" | "forbidden";
type SyncError = "offline" | "conflict" | "failed" | null;
type PreferencePatch = {
  today?: TodayLayout;
  favorites?: string[];
  quiet?: boolean;
  inheritToday?: true;
};
type Result = Promise<DisplaySnapshot | null>;
const Context = React.createContext<{
  quiet: boolean;
  remembered: boolean;
  saving: boolean;
  syncState: SyncState;
  syncError: SyncError;
  layout: PersonalLayout;
  today: TodayLayout;
  defaultToday: TodayLayout;
  personalizedToday: boolean;
  revision: number;
  defaultsRevision: number;
  canManageDefaults: boolean;
  setQuiet: (quiet: boolean) => Result;
  previewToday: (layout: TodayLayout | null) => void;
  saveToday: (layout: TodayLayout, expectedRevision?: number) => Result;
  resetToday: (expectedRevision?: number) => Result;
  saveDefaults: (layout: TodayLayout, expectedRevision?: number) => Result;
  toggleFavorite: (key: string, permittedKeys?: readonly string[]) => Result;
  refresh: () => Promise<void>;
}>({
  quiet: false,
  remembered: true,
  saving: false,
  syncState: "unsupported",
  syncError: null,
  layout: defaultPersonalLayout(),
  today: defaultPersonalLayout().today,
  defaultToday: defaultPersonalLayout().today,
  personalizedToday: false,
  revision: 0,
  defaultsRevision: 0,
  canManageDefaults: false,
  setQuiet: async () => null,
  previewToday: () => undefined,
  saveToday: async () => null,
  resetToday: async () => null,
  saveDefaults: async () => null,
  toggleFavorite: async () => null,
  refresh: async () => undefined,
});

const noopSubscribe = () => () => {};
const CACHE_BLOCKED = Symbol("cache-blocked");

function readCache(cacheKey: string): string | null | typeof CACHE_BLOCKED {
  try {
    return window.localStorage.getItem(cacheKey);
  } catch {
    return CACHE_BLOCKED;
  }
}

function parseCache(raw: string | null | typeof CACHE_BLOCKED): {
  snapshot: DisplaySnapshot | null;
  readable: boolean;
} {
  if (raw === CACHE_BLOCKED) return { snapshot: null, readable: false };
  try {
    const parsed = parseDisplaySnapshot(raw ? JSON.parse(raw) : null);
    return { snapshot: parsed.success ? parsed.data : null, readable: true };
  } catch {
    return { snapshot: null, readable: false };
  }
}

/** Canonical account preferences; owner-scoped storage is a read cache, never authority. */
export function DisplayPreferencesProvider({
  viewerId,
  children,
}: {
  viewerId: string;
  children: React.ReactNode;
}) {
  // Another viewer starts from nothing: no snapshot, load or save carries over.
  return (
    <ViewerDisplayPreferences key={viewerId} viewerId={viewerId}>
      {children}
    </ViewerDisplayPreferences>
  );
}

function ViewerDisplayPreferences({
  viewerId,
  children,
}: {
  viewerId: string;
  children: React.ReactNode;
}) {
  const cacheKey = `herewoven:display-account:${viewerId}:v1`;
  // The cached copy shows from just after hydration (the server and the
  // hydrating render have none) until a read or 401 sets the snapshot.
  const cachedRaw = React.useSyncExternalStore(
    noopSubscribe,
    () => readCache(cacheKey),
    () => null,
  );
  const cached = React.useMemo(() => parseCache(cachedRaw), [cachedRaw]);
  const [own, setOwn] = React.useState<{
    snapshot: DisplaySnapshot | null;
  } | null>(null);
  const snapshot = own ? own.snapshot : cached.snapshot;
  const setSnapshot = React.useCallback(
    (next: DisplaySnapshot | null) => setOwn({ snapshot: next }),
    [],
  );
  const current = React.useRef<DisplaySnapshot | null>(null);
  const [syncState, setSyncState] = React.useState<SyncState>("loading");
  const stateRef = React.useRef<SyncState>("loading");
  const [syncError, setSyncError] = React.useState<SyncError>(null);
  // Unremembered when the cache cannot be read, until a write says otherwise.
  const [rememberedWrite, setRemembered] = React.useState<boolean | null>(null);
  const remembered = rememberedWrite ?? cached.readable;
  const [saving, setSaving] = React.useState(false);
  const [preview, setPreview] = React.useState<TodayLayout | null>(null);
  const busy = React.useRef(false),
    loadSequence = React.useRef(0),
    mounted = React.useRef(true);
  const state = (next: SyncState) => {
    stateRef.current = next;
    setSyncState(next);
  };
  const publish = React.useCallback(
    (next: DisplaySnapshot) => {
      current.current = next;
      setSnapshot(next);
      try {
        window.localStorage.setItem(cacheKey, JSON.stringify(next));
        setRemembered(true);
      } catch {
        setRemembered(false);
      }
    },
    [cacheKey, setSnapshot],
  );
  // Starts from "loading" with no error: the first read sets neither first.
  const read = React.useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const response = await fetch("/api/users/display-preferences", {
        cache: "no-store",
      });
      const raw: unknown = await response.json().catch(() => null);
      if (!mounted.current || sequence !== loadSequence.current) return;
      const parsed = parseDisplaySnapshot(raw);
      if (response.ok && parsed.success) {
        publish(parsed.data);
        state("ready");
        return;
      }
      if (response.status === 401 || response.status === 403) {
        current.current = null;
        setSnapshot(null);
        setPreview(null);
        state("forbidden");
        return;
      }
      const code =
        raw && typeof raw === "object"
          ? (raw as { error?: { code?: string } }).error?.code
          : undefined;
      state(
        response.status === 404 || code === "DISPLAY_PREFERENCES_UNSUPPORTED"
          ? "unsupported"
          : "error",
      );
      setSyncError("failed");
    } catch {
      if (mounted.current && sequence === loadSequence.current) {
        state("error");
        setSyncError("offline");
      }
    }
  }, [publish, setSnapshot]);
  const refresh = React.useCallback(async () => {
    if (busy.current) return;
    state("loading");
    setSyncError(null);
    await read();
  }, [read]);
  // Mutations read the shown snapshot (publish also sets it straight away).
  React.useEffect(() => {
    current.current = snapshot;
  }, [snapshot]);
  React.useEffect(() => {
    mounted.current = true;
    if (!busy.current) void read();
    const focused = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", focused);
    return () => {
      mounted.current = false;
      loadSequence.current += 1;
      window.removeEventListener("focus", focused);
    };
  }, [read, refresh]);
  const mutate = React.useCallback(
    async (
      patch: PreferencePatch,
      household = false,
      expected?: number,
    ): Result => {
      const prior = current.current;
      if (busy.current || stateRef.current !== "ready" || !prior) return null;
      if (household && !prior.canManageDefaults) return null;
      const revision = household ? prior.defaultsRevision : prior.revision;
      if (expected !== undefined && expected !== revision) {
        setSyncError("conflict");
        return null;
      }
      busy.current = true;
      loadSequence.current += 1;
      setSaving(true);
      setSyncError(null);
      try {
        const response = await fetch(
          household
            ? "/api/family/display-defaults"
            : "/api/users/display-preferences",
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...patch,
              expectedRevision: expected ?? revision,
            }),
          },
        );
        const raw: unknown = await response.json().catch(() => null);
        if (!mounted.current) return null;
        const parsed = parseDisplaySnapshot(raw);
        if (!response.ok || !parsed.success) {
          setSyncError(response.status === 409 ? "conflict" : "failed");
          if (response.status === 401 || response.status === 403)
            state("forbidden");
          return null;
        }
        // Do not turn a malformed/later receipt into a successful local save.
        const received = household
          ? parsed.data.defaultsRevision
          : parsed.data.revision;
        const requestedToday = household
          ? parsed.data.defaultToday
          : parsed.data.layout.today;
        if (
          received !== revision + 1 ||
          (patch.today &&
            canonicalBodySignature(requestedToday) !==
              canonicalBodySignature(patch.today)) ||
          (patch.quiet !== undefined && parsed.data.quiet !== patch.quiet) ||
          (patch.inheritToday && parsed.data.personalizedToday)
        ) {
          setSyncError("failed");
          return null;
        }
        publish(parsed.data);
        setPreview(null);
        state("ready");
        return parsed.data;
      } catch {
        if (mounted.current) setSyncError("offline");
        return null;
      } finally {
        busy.current = false;
        if (mounted.current) setSaving(false);
      }
    },
    [publish],
  );
  const saveToday = React.useCallback(
    (today: TodayLayout, expected?: number) =>
      mutate({ today }, false, expected),
    [mutate],
  );
  const resetToday = React.useCallback(
    (expected?: number) => mutate({ inheritToday: true }, false, expected),
    [mutate],
  );
  const saveDefaults = React.useCallback(
    (today: TodayLayout, expected?: number) =>
      mutate({ today }, true, expected),
    [mutate],
  );
  const setQuiet = React.useCallback(
    (quiet: boolean) => mutate({ quiet }),
    [mutate],
  );
  const toggleFavorite = React.useCallback(
    (key: string, permittedKeys?: readonly string[]) => {
      const prior = current.current;
      if (!prior) return Promise.resolve(null);
      const permitted = permittedKeys
        ? prior.layout.favorites.filter((item) => permittedKeys.includes(item))
        : prior.layout.favorites;
      const favorites = permitted.includes(key)
        ? permitted.filter((item) => item !== key)
        : [...permitted, key];
      return mutate({ favorites });
    },
    [mutate],
  );
  const layout = snapshot?.layout ?? defaultPersonalLayout();
  return (
    <Context.Provider
      value={{
        quiet: snapshot?.quiet ?? false,
        remembered,
        saving,
        syncState,
        syncError,
        layout: normalizePersonalLayout(layout),
        today: preview ?? layout.today,
        defaultToday: snapshot?.defaultToday ?? defaultPersonalLayout().today,
        personalizedToday: snapshot?.personalizedToday ?? false,
        revision: snapshot?.revision ?? 0,
        defaultsRevision: snapshot?.defaultsRevision ?? 0,
        canManageDefaults: snapshot?.canManageDefaults ?? false,
        previewToday: setPreview,
        saveToday,
        resetToday,
        saveDefaults,
        setQuiet,
        toggleFavorite,
        refresh,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useDisplayPreferences() {
  return React.useContext(Context);
}
