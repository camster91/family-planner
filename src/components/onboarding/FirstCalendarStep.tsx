"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { CalendarDays, Check } from "lucide-react";
import { useOnboardingText } from "@/i18n/onboarding";
import { usePendingFormNavigationController } from "@/components/layout/pending-form-navigation";

type Provider = { id: "google" | "microsoft"; label: string };

/** GET /api/calendar/connections: the providers this server can sync with. */
export function readSyncProviders(payload: unknown): Provider[] {
  if (!payload || typeof payload !== "object") return [];
  const providers = (payload as { providers?: unknown }).providers;
  if (!Array.isArray(providers)) return [];
  return providers.filter(
    (p): p is Provider =>
      !!p &&
      typeof p === "object" &&
      ((p as Provider).id === "google" || (p as Provider).id === "microsoft") &&
      typeof (p as Provider).label === "string" &&
      (p as Provider).label.trim().length > 0,
  );
}

/**
 * First run, step 4: bring a calendar in. A pasted calendar link (iCloud,
 * Google or Outlook, read-only) works on every server; Google and Outlook
 * two-way sync is offered only when this server has it set up. Connecting
 * leaves for the provider and comes back to Settings, where the parent picks
 * which calendar to sync.
 */
export function FirstCalendarStep() {
  const text = useOnboardingText();
  const headingId = useId();
  const [url, setUrl] = useState("");
  const [name, setName] = useState(() => text("calendarDefaultName"));
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [connecting, setConnecting] = useState<Provider["id"] | null>(null);
  const [connectError, setConnectError] = useState("");
  usePendingFormNavigationController(adding);

  useEffect(() => {
    let live = true;
    // 404 means two-way sync is off on this server: only the link is offered.
    fetch("/api/calendar/connections", { cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        if (live) setProviders(readSyncProviders(payload));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  async function addLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const link = url.trim();
    const label = name.trim() || text("calendarDefaultName");
    if (!link || addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    setError("");
    try {
      const response = await fetch("/api/calendar/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: label.slice(0, 60), url: link }),
      });
      const payload: unknown = await response.json().catch(() => null);
      const id =
        payload && typeof payload === "object"
          ? (payload as { subscription?: { id?: unknown } }).subscription?.id
          : undefined;
      if (!response.ok || typeof id !== "string" || !id) {
        setError(text("calendarError"));
        return;
      }
      setAdded(true);
      setUrl("");
      // Fetch its events now rather than at the next scheduled refresh.
      void fetch(`/api/calendar/subscriptions/${encodeURIComponent(id)}/refresh`, {
        method: "POST",
      }).catch(() => {});
    } catch {
      setError(text("calendarError"));
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  }

  async function connect(provider: Provider) {
    if (connecting) return;
    setConnecting(provider.id);
    setConnectError("");
    try {
      const response = await fetch(`/api/calendar/connections/${provider.id}/start`, {
        method: "POST",
      });
      const payload: unknown = await response.json().catch(() => null);
      const target =
        payload && typeof payload === "object"
          ? (payload as { authorize_url?: unknown }).authorize_url
          : undefined;
      if (!response.ok || typeof target !== "string" || !target.startsWith("https://")) {
        setConnectError(text("calendarConnectError"));
        setConnecting(null);
        return;
      }
      window.location.assign(target);
    } catch {
      setConnectError(text("calendarConnectError"));
      setConnecting(null);
    }
  }

  return (
    <section aria-labelledby={headingId} className="space-y-6" data-testid="first-calendar">
      <div className="text-center">
        <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-2xl bg-[var(--accent-tint)]">
          <CalendarDays className="h-10 w-10 text-primary" aria-hidden="true" />
        </div>
        <h2 id={headingId} className="text-2xl font-bold text-foreground">
          {text("calendarTitle")}
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-muted-foreground">{text("calendarDescription")}</p>
      </div>

      <div className="mx-auto max-w-xl space-y-4">
        <form
          onSubmit={addLink}
          className="space-y-3 rounded-2xl border border-[var(--surface-separator)] bg-card p-5"
        >
          <h3 className="text-lg font-semibold text-foreground">{text("calendarLinkTitle")}</h3>
          <p className="text-sm text-muted-foreground">{text("calendarLinkHint")}</p>
          {added && (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-[var(--success-tint)] p-3 text-sm text-success-text">
              <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {text("calendarAdded")}
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-[var(--danger-tint)] p-3 text-sm text-danger-text">
              {error}
            </p>
          )}
          <div>
            <label htmlFor="first-calendar-url" className="label-apple">
              {text("calendarLinkLabel")}
            </label>
            <input
              id="first-calendar-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={url}
              maxLength={2048}
              disabled={adding}
              onChange={(event) => setUrl(event.target.value)}
              placeholder={text("calendarLinkPlaceholder")}
              className="input-apple"
            />
          </div>
          <div>
            <label htmlFor="first-calendar-name" className="label-apple">
              {text("calendarNameLabel")}
            </label>
            <input
              id="first-calendar-name"
              type="text"
              value={name}
              maxLength={60}
              disabled={adding}
              onChange={(event) => setName(event.target.value)}
              className="input-apple"
            />
          </div>
          <button
            type="submit"
            disabled={adding || !url.trim()}
            aria-busy={adding || undefined}
            className="btn-secondary min-h-[44px] w-full"
          >
            {adding ? text("calendarAdding") : text("calendarAdd")}
          </button>
        </form>

        {providers.length > 0 && (
          <section className="space-y-3 rounded-2xl border border-[var(--surface-separator)] bg-card p-5">
            <h3 className="text-lg font-semibold text-foreground">{text("calendarConnectTitle")}</h3>
            <p className="text-sm text-muted-foreground">{text("calendarConnectHint")}</p>
            {connectError && (
              <p role="alert" className="text-sm text-danger-text">
                {connectError}
              </p>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              {providers.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  disabled={connecting !== null || adding}
                  onClick={() => void connect(provider)}
                  className="btn-secondary min-h-[44px]"
                >
                  {connecting === provider.id
                    ? text("calendarConnecting", { provider: provider.label })
                    : text("calendarConnect", { provider: provider.label })}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
        <Link
          href="/dashboard/today"
          aria-disabled={adding || undefined}
          onClick={(event) => {
            if (adding) event.preventDefault();
          }}
          className={`${added ? "btn-filled" : "btn-secondary"} inline-flex min-h-[44px] items-center justify-center sm:min-w-[180px]`}
        >
          {added ? text("goToToday") : text("skipForNow")}
        </Link>
      </div>
    </section>
  );
}
