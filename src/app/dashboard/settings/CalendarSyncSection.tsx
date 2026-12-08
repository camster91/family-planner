"use client";

// Settings → Connected calendars (#264). Two-way sync with a member's Google
// or Outlook calendar. Renders nothing unless the server has calendar sync
// configured (the API answers 404 while it is off) and the viewer is a parent.

import { useCallback, useEffect, useState } from "react";
import { CalendarSync, Link2, RefreshCw, Unlink } from "lucide-react";
import { describeCalendarSync } from "@/lib/calendar-sync-status";
import { useNow } from "@/components/fridge/sync-status";
import { useClientValue } from "@/components/ui/use-hydrated";
import CalendarRemovalDialog, {
  focusCalendarSection,
} from "./CalendarRemovalDialog";
import SettingsDisclosure from "./SettingsDisclosure";
import SettingsIcon from "./SettingsIcon";
import ICloudConnectForm from "./ICloudConnectForm";
import {
  SyncHealthNotice,
  syncIssues,
  useSyncHealthCopy,
} from "@/components/calendar/CalendarSyncHealthBanner";
import {
  useSettingsCopy,
  useCalendarSyncCopy,
  SettingsText,
} from "./settings-copy";
import {
  settingsFeedback,
  settingsResponseError,
  type SettingsFeedback,
  type SettingsMessage,
} from "@/i18n/settings";

interface Provider {
  id: string;
  label: string;
}

interface Connection {
  id: string;
  provider: string;
  provider_label: string;
  calendar_id: string | null;
  calendar_name: string | null;
  push_mode: string;
  status: string;
  last_synced_at: string | null;
  last_error: string | null;
  conflicts_count: number;
  owner: { id: string; name: string };
  is_mine: boolean;
  /** Server-side sync health; absent from older servers. */
  health?: string;
}

interface RemoteCalendar {
  id: string;
  name: string;
  primary: boolean;
}

function isRemoteCalendar(value: unknown): value is RemoteCalendar {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Partial<RemoteCalendar>;
  return typeof row.id === "string" && row.id.length > 0 && typeof row.name === "string" && typeof row.primary === "boolean";
}

function syncCount(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const counts = value as Record<string, unknown>;
  const values = [counts.created, counts.updated, counts.deleted];
  if (!values.every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) return null;
  const total = (values as number[]).reduce((a, b) => a + b, 0);
  return Number.isSafeInteger(total) ? total : null;
}

type LoadState = "loading" | "available" | "unavailable" | "failed";

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isProvider(value: unknown): value is Provider {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const provider = value as Partial<Provider>;
  return typeof provider.id === "string" && typeof provider.label === "string";
}

function isConnection(value: unknown): value is Connection {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const connection = value as Partial<Connection>;
  const owner = connection.owner;
  return (
    typeof connection.id === "string" &&
    typeof connection.provider === "string" &&
    typeof connection.provider_label === "string" &&
    isNullableString(connection.calendar_id) &&
    isNullableString(connection.calendar_name) &&
    typeof connection.push_mode === "string" &&
    typeof connection.status === "string" &&
    isNullableString(connection.last_synced_at) &&
    isNullableString(connection.last_error) &&
    typeof connection.conflicts_count === "number" &&
    Number.isFinite(connection.conflicts_count) &&
    typeof owner === "object" &&
    owner !== null &&
    !Array.isArray(owner) &&
    typeof owner.id === "string" &&
    typeof owner.name === "string" &&
    typeof connection.is_mine === "boolean"
  );
}

const OUTCOMES: Record<string, { ok: boolean; key: SettingsMessage }> = {
  connected: { ok: true, key: "connected" },
  denied: { ok: false, key: "connectionDenied" },
  state: { ok: false, key: "connectionState" },
  exchange: { ok: false, key: "connectionExchange" },
  forbidden: { ok: false, key: "connectionForbidden" },
  limit: { ok: false, key: "connectionLimit" },
  scope: {
    ok: false,
    key: "connectionScope",
  },
  error: { ok: false, key: "connectionError" },
};

// Short, familiar button names; the provider label stays for everything else.
const CONNECT_LABELS: Record<string, SettingsMessage> = {
  google: "connectGoogle",
  microsoft: "connectOutlook",
  icloud: "connectICloud",
};

const BUTTON =
  "inline-flex items-center min-h-[44px] px-3 rounded-lg border border-input text-foreground hover:bg-muted disabled:opacity-60";

/** Last sync and any problem, in words (#271). */
function statusText(
  c: Connection,
  now: number,
  copy: ReturnType<typeof useSettingsCopy>,
  messages: import("@/lib/calendar-sync-status").CalendarSyncMessages,
): string {
  if (!c.calendar_id)
    return c.is_mine
      ? copy("chooseCalendarStatus")
      : copy("waitingOwner", { name: c.owner.name });
  // Only the member who connected can reconnect: tell everyone else who to ask.
  if (c.status === "reauth_required" && !c.is_mine)
    return copy("ownerReconnect", { name: c.owner.name });
  return describeCalendarSync({
    lastAttemptAt: c.last_synced_at,
    failed: c.status === "error" || c.status === "reauth_required",
    error: c.last_error,
    now,
    verb: "synced",
    failedFallback: copy(
      c.status === "reauth_required" ? "reconnectFallback" : "syncLastFailed",
    ),
    messages,
  }).text;
}

/** The provider's `calendar_sync` answer in the address, if any. */
function readProviderOutcome(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("calendar_sync");
  } catch {
    return null;
  }
}

function knownOutcome(outcome: string | null) {
  return outcome && Object.prototype.hasOwnProperty.call(OUTCOMES, outcome)
    ? OUTCOMES[outcome]
    : undefined;
}

type ConnectionsRead =
  | { kind: "unavailable" }
  | { kind: "available"; providers: Provider[]; connections: Connection[] }
  | { kind: "failed" };

/** One connections read, settled into what the section shows. */
async function fetchConnections(): Promise<ConnectionsRead> {
  try {
    const res = await fetch("/api/calendar/connections");
    // A 404 is the intentional feature-off response. Other failures are
    // transient and must leave the section mounted so a parent can retry.
    if (res.status === 404) return { kind: "unavailable" };
    if (!res.ok) throw new Error("Calendar connections unavailable");
    const data = await res.json();
    if (
      !data ||
      !Array.isArray(data.connections) ||
      !data.connections.every(isConnection) ||
      !Array.isArray(data.providers) ||
      !data.providers.every(isProvider)
    ) {
      throw new Error("Calendar connections response was invalid");
    }
    return { kind: "available", providers: data.providers, connections: data.connections };
  } catch {
    return { kind: "failed" };
  }
}

export default function CalendarSyncSection({
  onProviderReturn,
}: {
  onProviderReturn?: () => void;
} = {}) {
  const copy = useSettingsCopy();
  const syncCopy = useCalendarSyncCopy();
  const healthCopy = useSyncHealthCopy();
  const [loadState, setLoadState] = useState<LoadState>("loading");
  // The mount read starts busy; later reads set it from their handler.
  const [loadBusy, setLoadBusy] = useState(true);
  const [loadError, setLoadError] = useState<SettingsFeedback | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  // Keeps "Last synced 3 min ago" current (#271).
  const [mountedAt] = useState(() => Date.now());
  const now = useNow(30 * 1000) ?? mountedAt;
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  // iCloud connects with a form (Apple ID + app-specific password), not OAuth.
  const [icloudOpen, setIcloudOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<SettingsFeedback | null>(null);
  const [notice, setNotice] = useState<SettingsFeedback | null>(null);
  const [picking, setPicking] = useState<{
    id: string;
    calendars: RemoteCalendar[];
    value: string;
  } | null>(null);

  // Applies a finished read and hands its list to the caller.
  const applyConnections = useCallback((read: ConnectionsRead): Connection[] | null => {
    if (read.kind === "unavailable") {
      setProviders([]);
      setConnections([]);
      setLoadState("unavailable");
    } else if (read.kind === "available") {
      setProviders(read.providers);
      setConnections(read.connections);
      setLoadState("available");
    } else {
      // Keep a previously confirmed list visible while showing the retry
      // state. Its actions are disabled until the list is refreshed; a failed
      // read is not evidence that the household has no connections.
      setLoadState((current) =>
        current === "available" ? "available" : "failed",
      );
      setLoadError(settingsFeedback("calendarConnectionsLoadFailed"));
    }
    setLoadBusy(false);
    return read.kind === "available" ? read.connections : null;
  }, []);

  const readConnections = useCallback(
    () => fetchConnections().then(applyConnections),
    [applyConnections],
  );

  const load = useCallback((): Promise<Connection[] | null> => {
    setLoadBusy(true);
    setLoadError(null);
    return readConnections();
  }, [readConnections]);

  const openPicker = async (c: Connection) => {
    setBusy(`pick:${c.id}`);
    setError(null);
    try {
      const res = await fetch(
        `/api/calendar/sync-connections/${encodeURIComponent(c.id)}/calendars`,
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(settingsResponseError(data.error, "pickerFailed"));
        return;
      }
      if (!Array.isArray(data.calendars) || !data.calendars.every(isRemoteCalendar) ||
          new Set(data.calendars.map((item: RemoteCalendar) => item.id)).size !== data.calendars.length) {
        setError(settingsFeedback("pickerFailed"));
        return;
      }
      const cals: RemoteCalendar[] = data.calendars;
      const initial =
        c.calendar_id ?? cals.find((x) => x.primary)?.id ?? cals[0]?.id ?? "";
      setPicking({ id: c.id, calendars: cals, value: initial });
    } catch {
      setError(settingsFeedback("pickerFailed"));
    } finally {
      setBusy(null);
    }
  };

  // The provider's answer in the address is shown from the first render that
  // can read it (this section mounts on the client, after Settings loads);
  // the effect below then cleans the address.
  const providerOutcome = useClientValue(readProviderOutcome, null);
  const [shownOutcome, setShownOutcome] = useState<string | null>(null);
  if (providerOutcome !== shownOutcome) {
    setShownOutcome(providerOutcome);
    const known = knownOutcome(providerOutcome);
    if (known?.ok) setNotice(settingsFeedback(known.key));
    else if (known) setError(settingsFeedback(known.key));
  }

  useEffect(() => {
    const outcome = readProviderOutcome();
    readConnections().then((list) => {
      // Straight back from the provider: go on to the calendar choice.
      const waiting =
        outcome === "connected"
          ? list?.find((c) => c.is_mine && !c.calendar_id)
          : undefined;
      if (waiting) void openPicker(waiting);
    });
    try {
      if (knownOutcome(outcome)) {
        onProviderReturn?.();
        const url = new URL(window.location.href);
        url.searchParams.delete("calendar_sync");
        window.history.replaceState(null, "", url.toString());
      }
    } catch {
      // ignore
    }
  }, [readConnections, onProviderReturn]);

  // An unreadable write response is not proof of failure or success. Refresh
  // canonical state before enabling another command; never automatically retry.
  const holdUnconfirmed = () => {
    setNotice(null);
    setError(null);
    setDisconnecting(null);
    setLoadError(settingsFeedback("calendarChangeUnconfirmed"));
  };

  const replace = (c: Connection | null | undefined) => {
    if (!c) return;
    setConnections((prev) => prev.map((x) => (x.id === c.id ? c : x)));
  };

  const connect = async (provider: string) => {
    setError(null);
    setNotice(null);
    if (provider === "icloud") {
      setIcloudOpen(true);
      return;
    }
    setBusy(`connect:${provider}`);
    try {
      const res = await fetch(
        `/api/calendar/connections/${encodeURIComponent(provider)}/start`,
        { method: "POST" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.authorize_url !== "string") {
        setError(settingsResponseError(data.error, "connectFailed"));
        setBusy(null);
        return;
      }
      window.location.assign(data.authorize_url);
    } catch {
      setError(settingsFeedback("connectFailed"));
      setBusy(null);
    }
  };

  const patch = async (
    id: string,
    body: Record<string, string>,
    success: SettingsFeedback,
  ) => {
    setBusy(`save:${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/calendar/sync-connections/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status >= 500) holdUnconfirmed();
        else setError(settingsResponseError(data.error, "connectionSaveFailed"));
        return false;
      }
      if (!isConnection(data.connection) || data.connection.id !== id) {
        holdUnconfirmed();
        return false;
      }
      replace(data.connection);
      setNotice(success);
      return true;
    } catch {
      holdUnconfirmed();
      return false;
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async (c: Connection) => {
    setBusy(`sync:${c.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/calendar/sync-connections/${encodeURIComponent(c.id)}/sync`,
        { method: "POST" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status >= 500) holdUnconfirmed();
        else setError(settingsResponseError(data.error, "syncFailed"));
        return;
      }
      const r = data.result;
      if (!isConnection(data.connection) || data.connection.id !== c.id || !r ||
          !["ok", "error", "reauth_required", "not_ready", "superseded"].includes(r.status)) {
        holdUnconfirmed();
        return;
      }
      if (r?.status === "ok") {
        const inCount = syncCount(r.pulled);
        const outCount = syncCount(r.pushed);
        if (inCount === null || outCount === null) { holdUnconfirmed(); return; }
        replace(data.connection);
        setNotice(
          settingsFeedback(inCount === 1 ? "syncedOne" : "syncedMany", {
            inCount,
            outCount,
          }),
        );
      } else {
        replace(data.connection);
        setError(settingsFeedback(r.status === "reauth_required" ? "reconnectFallback" : "syncFailed"));
      }
    } catch {
      holdUnconfirmed();
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (c: Connection) => {
    setBusy(`remove:${c.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/calendar/sync-connections/${encodeURIComponent(c.id)}`,
        { method: "DELETE" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status >= 500) holdUnconfirmed();
        else setError(settingsResponseError(data.error, "connectionRemoveFailed"));
        return;
      }
      if (data.success !== true) { holdUnconfirmed(); return; }
      setConnections((prev) => prev.filter((x) => x.id !== c.id));
      setDisconnecting(null);
      focusCalendarSection("calendar-sync-heading");
      setNotice(
        settingsFeedback("disconnected", { provider: c.provider_label }),
      );
    } catch {
      holdUnconfirmed();
    } finally {
      setBusy(null);
    }
  };

  if (loadState === "unavailable") return null;

  const mineByProvider = new Set(
    connections.filter((c) => c.is_mine).map((c) => c.provider),
  );
  const connectable = providers.filter((p) => !mineByProvider.has(p.id));
  const controlsDisabled = busy !== null || loadBusy || loadError !== null;
  // Connections the server marks as not syncing (needs reconnect, keeps
  // failing, or a week without success): summarised above the list.
  const issues = syncIssues(connections);

  return (
    <SettingsDisclosure
      id="calendar-sync"
      headingId="calendar-sync-heading"
      title={copy("connectedCalendars")}
      description={copy("connectedDescription")}
      icon={<SettingsIcon icon={CalendarSync} tone="emerald" />}
      forceOpen={Boolean(notice || error || loadError || issues.length > 0)}
    >
      {issues.length > 0 && (
        <div className="mb-4">
          <SyncHealthNotice
            issues={issues}
            action={
              <div className="flex flex-wrap gap-2 pt-1">
                {issues
                  .filter((i) => i.health === "needs_reconnect" && i.is_mine)
                  .map((i) => (
                    <button
                      key={i.id}
                      type="button"
                      onClick={() => connect(i.provider)}
                      disabled={controlsDisabled}
                      className={BUTTON}
                      aria-label={healthCopy("reconnectLabel", {
                        provider: i.provider_label,
                      })}
                    >
                      <Link2 className="w-4 h-4 mr-2" aria-hidden="true" />
                      {healthCopy("reconnect")}
                    </button>
                  ))}
              </div>
            }
          />
        </div>
      )}
      {loadError && (
        <div className="mb-4 space-y-3">
          <p role="alert" className="text-sm text-danger-text">
            <SettingsText feedback={loadError} />
          </p>
          <button
            type="button"
            className="btn-secondary min-h-[44px]"
            disabled={loadBusy}
            onClick={() => void load()}
          >
            {copy("retryCalendarConnections")}
          </button>
        </div>
      )}

      {loadBusy && loadState === "available" && (
        <p role="status" className="text-sm text-muted-foreground mb-4">
          {copy("calendarConnectionsLoading")}
        </p>
      )}
      {loadState === "loading" || (loadBusy && loadState !== "available") ? (
        <p role="status" className="text-sm text-muted-foreground mb-4">
          {copy("calendarConnectionsLoading")}
        </p>
      ) : loadState === "failed" ? null : connections.length === 0 ? (
        <p className="text-sm text-muted-foreground mb-4">
          {copy("connectIntro")}
        </p>
      ) : (
        <ul className="space-y-3 mb-6">
          {connections.map((c) => (
            <li key={c.id} className="rounded-lg border border-border p-3">
              <div className="min-w-0">
                <div className="font-medium text-foreground break-words">
                  {c.provider_label}
                  {c.calendar_name ? ` · ${c.calendar_name}` : ""}
                </div>
                {!c.is_mine && (
                  <div className="text-xs text-muted-foreground">
                    {copy("connectedBy", { name: c.owner.name })}
                  </div>
                )}
                <div
                  className={`text-xs mt-1 ${c.status === "error" || c.status === "reauth_required" ? "text-danger-text" : "text-muted-foreground"}`}
                  role={
                    c.status === "error" || c.status === "reauth_required"
                      ? "status"
                      : undefined
                  }
                >
                  {c.status === "error" || c.status === "reauth_required"
                    ? copy("problem")
                    : ""}
                  {statusText(c, now, copy, syncCopy)}
                </div>
                {c.conflicts_count > 0 && (
                  <div className="text-xs text-muted-foreground mt-1">
                    {copy(
                      c.conflicts_count === 1 ? "conflictOne" : "conflictMany",
                      { count: c.conflicts_count },
                    )}
                  </div>
                )}
              </div>

              {picking?.id === c.id && (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <div className="flex-1 min-w-[12rem]">
                    <label
                      htmlFor={`cal-pick-${c.id}`}
                      className="block text-sm font-medium text-foreground mb-1"
                    >
                      {copy("calendarToSync")}
                    </label>
                    {picking.calendars.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {copy("noWritableCalendars")}
                      </p>
                    ) : (
                      <select
                        id={`cal-pick-${c.id}`}
                        className="input-field w-full min-h-[44px]"
                        value={picking.value}
                        onChange={(e) =>
                          setPicking({ ...picking, value: e.target.value })
                        }
                      >
                        {picking.calendars.map((cal) => (
                          <option key={cal.id} value={cal.id}>
                            {cal.name}
                            {cal.primary ? copy("mainSuffix") : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-primary inline-flex items-center min-h-[44px]"
                    disabled={
                      controlsDisabled ||
                      picking.calendars.length === 0 ||
                      !picking.value
                    }
                    onClick={async () => {
                      if (
                        await patch(
                          c.id,
                          { calendar_id: picking.value },
                          settingsFeedback("calendarSaved"),
                        )
                      ) {
                        setPicking(null);
                        const saved = { ...c, calendar_id: picking.value };
                        await syncNow(saved);
                      }
                    }}
                  >
                    {copy("save")}
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => setPicking(null)}
                  >
                    {copy("cancel")}
                  </button>
                </div>
              )}

              {c.is_mine && c.calendar_id && picking?.id !== c.id && (
                <fieldset className="mt-3">
                  <legend className="text-sm font-medium text-foreground mb-1">
                    {copy("whatGoesTo", { provider: c.provider_label })}
                  </legend>
                  <div className="flex flex-col gap-1">
                    {[
                      { value: "linked", label: copy("linkedOnly") },
                      { value: "all", label: copy("allEvents") },
                    ].map((opt) => (
                      <label
                        key={opt.value}
                        className="inline-flex items-center gap-2 min-h-[44px] cursor-pointer"
                      >
                        <input
                          type="radio"
                          name={`push-mode-${c.id}`}
                          value={opt.value}
                          checked={c.push_mode === opt.value}
                          disabled={controlsDisabled}
                          onChange={() =>
                            patch(
                              c.id,
                              { push_mode: opt.value },
                              opt.value === "all"
                                ? settingsFeedback("allEventsSaved")
                                : settingsFeedback("linkedEventsSaved"),
                            )
                          }
                        />
                        <span className="text-sm text-foreground">
                          {opt.label}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              <div className="flex flex-wrap gap-2 mt-3">
                {c.calendar_id && c.status !== "reauth_required" && (
                  <button
                    type="button"
                    onClick={() => syncNow(c)}
                    disabled={controlsDisabled}
                    className={BUTTON}
                    aria-label={copy("syncLabel", {
                      provider: c.provider_label,
                    })}
                  >
                    <RefreshCw
                      className={`w-4 h-4 mr-2 ${busy === `sync:${c.id}` ? "animate-spin motion-reduce:animate-none" : ""}`}
                      aria-hidden="true"
                    />
                    {copy("syncNow")}
                  </button>
                )}
                {c.is_mine && c.status === "reauth_required" && (
                  <button
                    type="button"
                    onClick={() => connect(c.provider)}
                    disabled={controlsDisabled}
                    className={BUTTON}
                  >
                    <Link2 className="w-4 h-4 mr-2" aria-hidden="true" />
                    {copy("reconnect")}
                  </button>
                )}
                {c.is_mine &&
                  picking?.id !== c.id &&
                  c.status !== "reauth_required" && (
                    <button
                      type="button"
                      onClick={() => openPicker(c)}
                      disabled={controlsDisabled}
                      className={BUTTON}
                      aria-label={copy(
                        c.calendar_id
                          ? "changeCalendarLabel"
                          : "chooseCalendarLabel",
                        { provider: c.provider_label },
                      )}
                    >
                      {c.calendar_id
                        ? copy("changeCalendar")
                        : copy("chooseCalendar")}
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setDisconnecting(c);
                  }}
                  disabled={controlsDisabled}
                  className="inline-flex items-center min-h-[44px] px-3 rounded-lg border border-[var(--danger-tint)] text-danger-text hover:bg-[var(--danger-tint)] disabled:opacity-60"
                  aria-label={copy("disconnectLabel", {
                    provider: c.provider_label,
                  })}
                >
                  <Unlink className="w-4 h-4 mr-2" aria-hidden="true" />
                  {copy("disconnect")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {icloudOpen && (
        <ICloudConnectForm
          onCancel={() => setIcloudOpen(false)}
          onConnected={async ({ id }) => {
            setIcloudOpen(false);
            setNotice(settingsFeedback("connected"));
            const list = await load();
            const fresh = list?.find((c) => c.id === id);
            if (fresh && !fresh.calendar_id) void openPicker(fresh);
          }}
        />
      )}

      {connectable.length > 0 && !icloudOpen && (
        <div className="flex flex-wrap gap-2">
          {connectable.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => connect(p.id)}
              disabled={controlsDisabled}
              className="btn-primary inline-flex items-center min-h-[44px]"
            >
              <Link2 className="w-4 h-4 mr-2" aria-hidden="true" />
              {busy === `connect:${p.id}`
                ? copy("opening")
                : Object.prototype.hasOwnProperty.call(CONNECT_LABELS, p.id)
                  ? copy(CONNECT_LABELS[p.id])
                  : copy("connectProvider", { provider: p.label })}
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground mt-3">
        {copy("connectionPrivacy")}
      </p>

      <div aria-live="polite" className="mt-3">
        {error && !disconnecting && (
          <p className="text-sm text-danger-text">
            <SettingsText feedback={error} />
          </p>
        )}
        {notice && (
          <p className="text-sm text-success-text">
            <SettingsText feedback={notice} />
          </p>
        )}
      </div>
      {disconnecting && (
        <CalendarRemovalDialog
          title={`${copy("disconnect")} ${disconnecting.provider_label}`}
          description={copy(
            disconnecting.is_mine
              ? "disconnectMineConfirm"
              : "disconnectOtherConfirm",
            {
              provider: disconnecting.provider_label,
              calendar: disconnecting.calendar_name
                ? ` (${disconnecting.calendar_name})`
                : "",
              name: disconnecting.owner.name,
            },
          )}
          action={copy("disconnect")}
          busy={busy !== null || loadBusy}
          error={error}
          onCancel={() => {
            setDisconnecting(null);
            setError(null);
          }}
          onConfirm={() => void disconnect(disconnecting)}
        />
      )}
    </SettingsDisclosure>
  );
}
