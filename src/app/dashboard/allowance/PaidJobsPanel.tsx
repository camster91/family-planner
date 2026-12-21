"use client";

import * as React from "react";
import { Check, CircleDollarSign, Heart, PiggyBank, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Dialog } from "@/components/ui/dialog";
import { InsetList, SectionHeader } from "@/components/ui/list-row";
import { paidJobsMessages, type PaidJobsCopy } from "@/i18n/paid-jobs";
import {
  JOB_SIZES,
  PRICE_LIST,
  formatCents,
  isValidSplit,
  sizeForPrice,
  suggestedSplit,
  type JobSize,
  type StarterTemplateId,
} from "@/lib/paid-jobs";

/**
 * Kids' paid jobs on the allowance page.
 *
 * Kid: my paid jobs with prices, earned this week and my three jars.
 * Parent: per kid — jobs to check (approve / send back through the existing
 * chore check), the job board (add, reprice, remove, starter sets), payday
 * with a manual Spend / Save / Share split, and jar balances.
 * Status is always written in words, never colour alone; targets are ≥44px.
 */

type JobStatus = "open" | "waiting" | "approved" | "paid";
type Job = {
  id: string;
  kid_id: string;
  title: string;
  price_cents: number;
  status: JobStatus;
  sent_back_reason: string | null;
};
type Kid = {
  id: string;
  name: string;
  avatar_url: string | null;
  jobs: Job[];
  unpaid_cents: number;
  earned_this_week_cents: number;
  jars: { spend_cents: number; save_cents: number; share_cents: number };
  last_payday: { id: string; total_cents: number; paid_at: string } | null;
};
type Summary = { role: "parent" | "kid"; payday_weekday: number; kids: Kid[] };

function isSummary(value: unknown): value is Summary {
  const data = value as Summary;
  return (
    !!data &&
    (data.role === "parent" || data.role === "kid") &&
    Number.isInteger(data.payday_weekday) &&
    Array.isArray(data.kids) &&
    data.kids.every((kid) => typeof kid?.id === "string" && Array.isArray(kid.jobs) && Number.isFinite(kid.unpaid_cents))
  );
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-paid-job-key`;

type SendResult = { ok: boolean; status: number; data: { code?: string; error?: string } | null };

async function send(url: string, method: string, body?: unknown, idempotent = false): Promise<SendResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (idempotent) headers["Idempotency-Key"] = newKey();
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await response.json().catch(() => null)) as SendResult["data"];
  return { ok: response.ok, status: response.status, data };
}

export function PaidJobsPanel({ locale, role }: { locale: "en" | "es"; role: string | null }) {
  const copy = paidJobsMessages[locale];
  const [summary, setSummary] = React.useState<Summary | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  // Only the id is kept: the dialog always shows the latest server total.
  const [paydayKidId, setPaydayKidId] = React.useState<string | null>(null);
  const readRef = React.useRef(0);

  const load = React.useCallback(async () => {
    const read = ++readRef.current;
    try {
      const response = await fetch(`/api/allowance/jobs?tz=${encodeURIComponent(timeZone())}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Load failed");
      const data = await response.json();
      if (!isSummary(data)) throw new Error("Invalid summary");
      if (read !== readRef.current) return;
      setSummary(data);
      setLoadError(false);
    } catch {
      if (read === readRef.current) setLoadError(true);
    }
  }, []);

  React.useEffect(() => {
    void load();
    return () => {
      readRef.current += 1;
    };
  }, [load]);

  /** Run one change, then re-read the canonical summary from the server. */
  const run: Run = async (action, onDone) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await action();
      if (!result.ok) {
        setActionError(result.data?.code === "TOTAL_CHANGED" ? copy.totalChanged : result.data?.error || copy.actionFailed);
      } else onDone?.();
    } catch {
      setActionError(copy.actionFailed);
    } finally {
      await load();
      setBusy(false);
    }
  };

  if (!role) return null;
  if (!summary) {
    return loadError ? (
      <ErrorBox text={copy.loadFailed} retry={copy.retry} onRetry={() => void load()} />
    ) : (
      <div className="list-inset" aria-busy="true">
        <div className="row-apple">
          <div className="h-3 w-40 rounded-full shimmer" />
        </div>
      </div>
    );
  }

  const messages = (
    <>
      {actionError && (
        <ErrorBox
          text={actionError}
          retry={copy.retry}
          onRetry={() => {
            setActionError(null);
            void load();
          }}
        />
      )}
      {notice && (
        <p role="status" className="text-body text-label-secondary">
          {notice}
        </p>
      )}
    </>
  );

  if (summary.role === "kid") {
    const me = summary.kids[0];
    if (!me) return null;
    return (
      <section aria-labelledby="paid-jobs-kid" className="space-y-4">
        <h2 id="paid-jobs-kid" className="text-title-3 font-semibold">
          {copy.myJobs}
        </h2>
        {messages}
        <div className="grid grid-cols-2 gap-3">
          <Stat label={copy.earnedThisWeek} value={formatCents(me.earned_this_week_cents, locale)} />
          <Stat label={copy.waitingForPayday} value={formatCents(me.unpaid_cents, locale)} />
        </div>
        <Jars kid={me} copy={copy} locale={locale} heading={copy.myJars} />
        {me.jobs.length === 0 ? (
          <p className="text-body text-label-secondary">{copy.noJobsKid}</p>
        ) : (
          <InsetList>
            {me.jobs.map((job, index) => (
              <div key={job.id} className={index === me.jobs.length - 1 ? "" : "border-b border-[var(--surface-separator)]"}>
                <div className="row-apple">
                  <div className="flex-1 min-w-0">
                    <div className="text-body text-label-primary break-words">
                      {job.title} · <span className="font-semibold">{formatCents(job.price_cents, locale)}</span>
                    </div>
                    <div className="text-footnote text-label-secondary break-words">
                      {job.status === "open" && job.sent_back_reason
                        ? `${copy.sentBack}: ${job.sent_back_reason}`
                        : statusText(job.status, copy)}
                    </div>
                  </div>
                  {job.status === "open" && (
                    <button
                      type="button"
                      disabled={busy}
                      className="btn-tinted min-h-11 min-w-11 inline-flex items-center gap-1"
                      onClick={() => void run(() => send("/api/chores/complete", "POST", { choreId: job.id }, true))}
                    >
                      <Check className="h-4 w-4" aria-hidden="true" />
                      {copy.iDidIt}
                    </button>
                  )}
                  {job.status === "waiting" && (
                    <button
                      type="button"
                      disabled={busy}
                      className="btn-tinted min-h-11 min-w-11 inline-flex items-center gap-1"
                      onClick={() => void run(() => send("/api/chores/uncomplete", "POST", { choreId: job.id }))}
                    >
                      <Undo2 className="h-4 w-4" aria-hidden="true" />
                      {copy.undo}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </InsetList>
        )}
      </section>
    );
  }

  const weekdays = copy.weekdays.split(",");
  const paydayKid = paydayKidId ? summary.kids.find((kid) => kid.id === paydayKidId) ?? null : null;
  return (
    <section aria-labelledby="paid-jobs-parent" className="space-y-4">
      <div>
        <h2 id="paid-jobs-parent" className="text-title-3 font-semibold">
          {copy.title}
        </h2>
        <p className="text-footnote text-label-secondary">{copy.intro}</p>
        <p className="text-footnote text-label-secondary">{copy.priceList}</p>
      </div>
      <label className="flex flex-wrap items-center gap-2 text-body">
        {copy.paydayDay}
        <select
          className="min-h-11 rounded-lg border border-[var(--surface-separator)] bg-transparent px-3"
          value={summary.payday_weekday}
          disabled={busy}
          onChange={(event) => {
            const payday_weekday = Number(event.target.value);
            void run(
              () => send("/api/allowance/payday", "PATCH", { payday_weekday }),
              () => setNotice(copy.paydaySaved),
            );
          }}
        >
          {weekdays.map((day, index) => (
            <option key={day} value={index}>
              {day}
            </option>
          ))}
        </select>
      </label>
      {messages}
      {summary.kids.length === 0 ? (
        <p className="text-body text-label-secondary">{copy.noKids}</p>
      ) : (
        summary.kids.map((kid) => (
          <KidCard
            key={kid.id}
            kid={kid}
            copy={copy}
            locale={locale}
            busy={busy}
            run={run}
            onPayday={() => {
              setActionError(null);
              setPaydayKidId(kid.id);
            }}
          />
        ))
      )}
      {paydayKid && paydayKid.unpaid_cents > 0 && (
        <PaydayDialog
          key={`${paydayKid.id}:${paydayKid.unpaid_cents}`}
          kid={paydayKid}
          copy={copy}
          locale={locale}
          busy={busy}
          error={actionError}
          onClose={() => {
            if (busy) return;
            setActionError(null);
            setPaydayKidId(null);
          }}
          onConfirm={(split) =>
            void run(
              () => send("/api/allowance/payday", "POST", { kid_id: paydayKid.id, total_cents: paydayKid.unpaid_cents, ...split }, true),
              () => setPaydayKidId(null),
            )
          }
        />
      )}
    </section>
  );
}

function statusText(status: JobStatus, copy: PaidJobsCopy) {
  if (status === "waiting") return copy.statusWaiting;
  if (status === "approved" || status === "paid") return copy.statusApproved;
  return copy.statusOpen;
}

function ErrorBox({ text, retry, onRetry }: { text: string; retry: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-xl bg-[var(--surface-fill-secondary)] p-4 text-body">
      <p>{text}</p>
      <button type="button" className="btn-tinted min-h-11 mt-2" onClick={onRetry}>
        {retry}
      </button>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[var(--surface-fill-secondary)] p-4">
      <div className="text-footnote text-label-secondary">{label}</div>
      <div className="text-title-2 font-semibold text-label-primary">{value}</div>
    </div>
  );
}

function Jars({ kid, copy, locale, heading }: { kid: Kid; copy: PaidJobsCopy; locale: "en" | "es"; heading: string }) {
  const jars = [
    { label: copy.spend, cents: kid.jars.spend_cents, Icon: CircleDollarSign },
    { label: copy.save, cents: kid.jars.save_cents, Icon: PiggyBank },
    { label: copy.share, cents: kid.jars.share_cents, Icon: Heart },
  ];
  return (
    <div>
      <SectionHeader>{heading}</SectionHeader>
      <ul className="grid grid-cols-3 gap-2">
        {jars.map(({ label, cents, Icon }) => (
          <li key={label} className="rounded-xl bg-[var(--surface-fill-secondary)] p-3 text-center">
            <Icon className="mx-auto h-6 w-6 text-label-secondary" aria-hidden="true" />
            <div className="text-footnote text-label-secondary">{label}</div>
            <div className="text-headline font-semibold text-label-primary">{formatCents(cents, locale)}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Run = (action: () => Promise<SendResult>, onDone?: () => void) => Promise<void>;

function KidCard({
  kid,
  copy,
  locale,
  busy,
  run,
  onPayday,
}: {
  kid: Kid;
  copy: PaidJobsCopy;
  locale: "en" | "es";
  busy: boolean;
  run: Run;
  onPayday: () => void;
}) {
  const [title, setTitle] = React.useState("");
  const [size, setSize] = React.useState<JobSize>("quick");
  const waiting = kid.jobs.filter((job) => job.status === "waiting");
  const open = kid.jobs.filter((job) => job.status === "open");
  const approved = kid.jobs.filter((job) => job.status === "approved");
  const sizeLabel = (value: JobSize) => `${copy[value]} · ${formatCents(PRICE_LIST[value], locale)}`;
  const applyTemplate = (template: StarterTemplateId) =>
    void run(() => send("/api/allowance/jobs", "POST", { kid_id: kid.id, template }, true));
  const headingId = `paid-kid-${kid.id}`;

  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded-2xl border border-[var(--surface-separator)] p-4">
      <div className="flex items-center gap-3">
        <Avatar name={kid.name || "?"} src={kid.avatar_url} size="sm" />
        <h3 id={headingId} className="flex-1 text-headline font-semibold break-words">
          {kid.name}
        </h3>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Stat label={copy.waitingForPayday} value={formatCents(kid.unpaid_cents, locale)} />
        <Stat label={copy.earnedThisWeek} value={formatCents(kid.earned_this_week_cents, locale)} />
      </div>
      <button
        type="button"
        disabled={busy || kid.unpaid_cents <= 0}
        onClick={onPayday}
        className="btn-tinted min-h-11 w-full"
      >
        {kid.unpaid_cents > 0 ? `${copy.paydayDone} · ${formatCents(kid.unpaid_cents, locale)}` : copy.nothingToPay}
      </button>
      {kid.last_payday && (
        <p className="text-footnote text-label-secondary">
          {copy.lastPayday}: {formatCents(kid.last_payday.total_cents, locale)} ·{" "}
          {new Date(kid.last_payday.paid_at).toLocaleDateString(locale)}
        </p>
      )}
      <Jars kid={kid} copy={copy} locale={locale} heading={copy.jars} />

      {waiting.length > 0 && (
        <div>
          <SectionHeader>{copy.toCheck}</SectionHeader>
          <InsetList>
            {waiting.map((job, index) => (
              <div key={job.id} className={index === waiting.length - 1 ? "" : "border-b border-[var(--surface-separator)]"}>
                <div className="row-apple flex-wrap">
                  <div className="flex-1 min-w-0 text-body break-words">
                    {job.title} · <span className="font-semibold">{formatCents(job.price_cents, locale)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-tinted min-h-11 inline-flex items-center gap-1"
                    onClick={() => void run(() => send("/api/chores/verify", "POST", { choreId: job.id, decision: "approve" }))}
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    {copy.approve}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="min-h-11 rounded-full px-3 text-subhead font-semibold inline-flex items-center gap-1 text-label-secondary"
                    onClick={() =>
                      void run(() => send("/api/chores/verify", "POST", { choreId: job.id, decision: "reject", verificationNotes: copy.sentBack }))
                    }
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    {copy.sendBack}
                  </button>
                </div>
              </div>
            ))}
          </InsetList>
        </div>
      )}

      <div>
        <SectionHeader>{copy.board}</SectionHeader>
        {open.length === 0 ? (
          <p className="text-body text-label-secondary">{copy.boardEmpty}</p>
        ) : (
          <InsetList>
            {open.map((job, index) => (
              <div key={job.id} className={index === open.length - 1 ? "" : "border-b border-[var(--surface-separator)]"}>
                <div className="row-apple flex-wrap">
                  <div className="flex-1 min-w-0 text-body break-words">{job.title}</div>
                  <label className="sr-only" htmlFor={`price-${job.id}`}>
                    {`${copy.changePrice}: ${job.title}`}
                  </label>
                  <select
                    id={`price-${job.id}`}
                    className="min-h-11 rounded-lg border border-[var(--surface-separator)] bg-transparent px-2"
                    value={sizeForPrice(job.price_cents) ?? "regular"}
                    disabled={busy}
                    onChange={(event) => {
                      const next = event.target.value as JobSize;
                      void run(() => send(`/api/allowance/jobs/${job.id}`, "PATCH", { price_cents: PRICE_LIST[next] }));
                    }}
                  >
                    {JOB_SIZES.map((value) => (
                      <option key={value} value={value}>
                        {sizeLabel(value)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`${copy.remove}: ${job.title}`}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-label-secondary"
                    onClick={() => void run(() => send(`/api/allowance/jobs/${job.id}`, "DELETE"))}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </InsetList>
        )}
      </div>

      {approved.length > 0 && (
        <div>
          <SectionHeader>{copy.approvedUnpaid}</SectionHeader>
          <ul className="text-body space-y-1">
            {approved.map((job) => (
              <li key={job.id} className="break-words">
                {job.title} · {formatCents(job.price_cents, locale)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const name = title.trim();
          if (!name) return;
          void run(
            () => send("/api/allowance/jobs", "POST", { kid_id: kid.id, jobs: [{ title: name, price_cents: PRICE_LIST[size] }] }, true),
            () => setTitle(""),
          );
        }}
      >
        <label className="flex min-w-[12rem] flex-1 flex-col text-footnote text-label-secondary">
          {copy.jobName}
          <input
            className="min-h-11 rounded-lg border border-[var(--surface-separator)] bg-transparent px-3 text-body text-label-primary"
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="flex flex-col text-footnote text-label-secondary">
          {copy.jobSize}
          <select
            className="min-h-11 rounded-lg border border-[var(--surface-separator)] bg-transparent px-2 text-body text-label-primary"
            value={size}
            onChange={(event) => setSize(event.target.value as JobSize)}
          >
            {JOB_SIZES.map((value) => (
              <option key={value} value={value}>
                {sizeLabel(value)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={busy || !title.trim()} className="btn-tinted min-h-11">
          {copy.add}
        </button>
      </form>

      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-subhead font-semibold">{copy.starterSets}</summary>
        <p className="text-footnote text-label-secondary">{copy.starterHelp}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" disabled={busy} className="btn-tinted min-h-11" onClick={() => applyTemplate("younger")}>
            {copy.younger}
          </button>
          <button type="button" disabled={busy} className="btn-tinted min-h-11" onClick={() => applyTemplate("older")}>
            {copy.older}
          </button>
        </div>
      </details>
    </section>
  );
}

function PaydayDialog({
  kid,
  copy,
  locale,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  kid: Kid;
  copy: PaidJobsCopy;
  locale: "en" | "es";
  busy: boolean;
  /** Shown inside the dialog: the page banner sits under the modal overlay. */
  error: string | null;
  onClose: () => void;
  onConfirm: (split: { spend_cents: number; save_cents: number; share_cents: number }) => void;
}) {
  const total = kid.unpaid_cents;
  const initial = suggestedSplit(total);
  const [parts, setParts] = React.useState({
    spend_cents: String(initial.spend_cents),
    save_cents: String(initial.save_cents),
    share_cents: String(initial.share_cents),
  });
  const cents = (value: string) => (/^\d{1,7}$/.test(value.trim()) ? Number(value.trim()) : NaN);
  const split = { spend_cents: cents(parts.spend_cents), save_cents: cents(parts.save_cents), share_cents: cents(parts.share_cents) };
  const entered = (split.spend_cents || 0) + (split.save_cents || 0) + (split.share_cents || 0);
  const left = total - entered;
  const valid = isValidSplit(total, split);
  const fields: Array<{ key: keyof typeof parts; label: string }> = [
    { key: "spend_cents", label: copy.spend },
    { key: "save_cents", label: copy.save },
    { key: "share_cents", label: copy.share },
  ];
  return (
    <Dialog open title={`${copy.paydayTitle}: ${kid.name}`} description={copy.paydayHelp} closeLabel={copy.close} onClose={busy ? undefined : onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !busy) onConfirm(split);
        }}
      >
        <p className="text-body font-semibold">
          {copy.total}: {formatCents(total, locale)}
        </p>
        {fields.map(({ key, label }) => (
          <label key={key} className="flex items-center justify-between gap-3 text-body">
            <span>{`${label} (¢)`}</span>
            <input
              inputMode="numeric"
              className="min-h-11 w-32 rounded-lg border border-[var(--surface-separator)] bg-transparent px-3 text-right"
              value={parts[key]}
              onChange={(event) => setParts((current) => ({ ...current, [key]: event.target.value }))}
            />
          </label>
        ))}
        <p role="status" aria-live="polite" className="text-body">
          {left < 0 ? copy.tooMuch : `${copy.leftToSplit}: ${formatCents(Math.max(0, left), locale)}`}
        </p>
        {error && (
          <p role="alert" className="text-body text-danger-text">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-tinted min-h-11" disabled={busy} onClick={onClose}>
            {copy.cancel}
          </button>
          <button
            type="submit"
            disabled={!valid || busy}
            className="btn-filled min-h-11 disabled:opacity-50"
          >
            {busy ? copy.working : copy.confirmPayday}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
