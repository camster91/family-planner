"use client";
import { PreparationButton } from "@/components/calendar/preparation/PreparationProvider";
import { ScheduleReviewButton } from "@/components/calendar/review/ScheduleReviewProvider";
import * as React from "react";
import {
  CalendarReadHeld,
  useCalendarReadScope,
  type CalendarReadScope,
} from "@/components/calendar/CalendarReadScope";
import { CalendarReadOwnerChanged } from "@/lib/calendar-read-owner";
import Link from "next/link";
import { useCoreTranslation } from "@/i18n/core";
import {
  calendarPlannerMessages,
  type CalendarPlannerMessage,
} from "@/i18n/calendar-planner";
import { useDraftAwareRouter as useRouter } from "@/components/layout/owned-draft-navigation";
import { useDisplayLocale } from "@/components/ui/use-display-locale";
import { useHydrated } from "@/components/ui/use-hydrated";
import {
  addDays,
  adjacentPlanningDate,
  dateAt,
  dayKey,
  matchesSource,
  overlappingEvents,
  planningHref,
  planningRange,
  segmentEvent,
  visibleDays,
  layoutDayEvents,
  hasClockChange,
  type PlanningView,
} from "@/lib/calendar-planning/view";
import {
  fetchPlanningRange,
  fetchPlanningSources,
  type PlanningEvent,
} from "@/lib/calendar-planning/fetch";
import { CALENDAR_CHANGED_EVENT } from "@/lib/calendar-planning/changes";
import styles from "./calendar-planner.module.css";
import { allDayCovers, allDayDays } from "@/lib/all-day";
import { EventPeopleLine } from "@/components/calendar/EventPeopleLine";
import { MEMBER_COLOR_CSS, isMemberColorKey } from "@/lib/member-colors";
import { PersonFilter } from "@/components/ui/person-filter";
import { usePersonFilter } from "@/lib/person-filter-preference";
import {
  firstName,
  matchesPerson,
  type PersonOption,
} from "@/lib/person-display";
import {
  SyncNotice,
  UpdatedLine,
  useNow,
} from "@/components/fridge/sync-status";
import { useOnline } from "@/components/fridge/use-board-sync";

type Subscription = { id: string; name: string; color: string | null };
const NO_PEOPLE: ReadonlyArray<PersonOption> = [];
const participantKeys = (e: PlanningEvent) =>
  (e.participants ?? []).map((person) => `${person.kind}:${person.id}`);
export function CalendarPlanner({
  readScope: suppliedReadScope,
  initialDate,
  initialView,
  focusStart,
  canEditEvents = false,
  calendarSyncAvailable = false,
  refreshKey = 0,
  chooseLocalToday = false,
  headerAction,
  people = NO_PEOPLE,
}: {
  readScope?: CalendarReadScope;
  initialDate: string;
  initialView?: PlanningView;
  focusStart?: string;
  canEditEvents?: boolean;
  calendarSyncAvailable?: boolean;
  refreshKey?: unknown;
  chooseLocalToday?: boolean;
  headerAction?: React.ReactNode;
  /**
   * Household people events can be for, for the "Everyone · Mia" filter.
   * Empty when people on events is off; then no filter is shown.
   */
  people?: ReadonlyArray<PersonOption>;
}) {
  const localReadScope = useCalendarReadScope();
  const readScope = suppliedReadScope ?? localReadScope;
  const { t } = useCoreTranslation();
  const msg = (
    key: CalendarPlannerMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, calendarPlannerMessages);
  const router = useRouter(),
    locale = useDisplayLocale();
  const now = useNow(15000),
    online = useOnline();
  const [sourcesExpanded, setSourcesExpanded] = React.useState(false);
  const [loadedAt, setLoadedAt] = React.useState<number | null>(null);
  // The viewer's zone is known only once hydrated; until then the planner
  // renders the deterministic UTC shell.
  const local = useHydrated();
  const [date, setDate] = React.useState(initialDate),
    [view, setView] = React.useState<PlanningView>(initialView || "week");
  // Once hydrated, and whenever the requested page changes, pick the
  // viewer's local date and a view that suits the screen (previous-value
  // pattern: adjusted while rendering, before anything is shown).
  const placement = JSON.stringify([
    initialDate,
    initialView ?? null,
    chooseLocalToday,
    focusStart ?? null,
  ]);
  const [placedFor, setPlacedFor] = React.useState<string | null>(null);
  if (local && placedFor !== placement) {
    setPlacedFor(placement);
    const focusedLocalDate =
      chooseLocalToday && focusStart && Number.isFinite(Date.parse(focusStart))
        ? dayKey(new Date(focusStart), true)
        : null;
    setDate(
      focusedLocalDate ||
        (chooseLocalToday ? dayKey(new Date(), true) : initialDate),
    );
    setView(
      initialView ||
        (window.matchMedia?.("(max-width: 639px)").matches ? "agenda" : "week"),
    );
  }
  const peopleKeys = React.useMemo(
    () => people.map((person) => person.key),
    [people],
  );
  const [person, setPerson] = usePersonFilter("calendar", peopleKeys);
  const personName = firstName(
    people.find((candidate) => candidate.key === person)?.name ?? "",
  );
  const [filter, setFilter] = React.useState("all"),
    [sources, setSources] = React.useState<Subscription[]>([]),
    [sourceState, setSourceState] = React.useState<
      "loading" | "ready" | "error"
    >("loading");
  const [data, setData] = React.useState<PlanningEvent[]>([]),
    [state, setState] = React.useState<"loading" | "ready" | "error">(
      "loading",
    ),
    [truncated, setTruncated] = React.useState(false),
    [retry, setRetry] = React.useState(0);
  const [eventRevision, setEventRevision] = React.useState(0);
  const [selected, setSelected] = React.useState<PlanningEvent | null>(null);
  const gridViewport = React.useRef<HTMLDivElement>(null);
  const requestId = React.useRef(0),
    dialog = React.useRef<HTMLDialogElement>(null),
    trigger = React.useRef<HTMLElement | null>(null),
    connectionMenu = React.useRef<HTMLDetailsElement>(null);
  const closeConnectionMenu = (restoreFocus = true) => {
    const menu = connectionMenu.current;
    if (!menu?.open) return;
    menu.open = false;
    if (restoreFocus) menu.querySelector("summary")?.focus();
  };
  const closeConnectionMenuOnEscape = (
    event: React.KeyboardEvent<HTMLDetailsElement>,
  ) => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.preventDefault();
    event.stopPropagation();
    closeConnectionMenu();
  };
  React.useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = connectionMenu.current;
      if (menu && !menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  const days = visibleDays(date, view, local),
    range = planningRange(date, view, local),
    start = range?.start || "",
    end = range?.end || "";
  const displayState = range ? state : "unsupported";
  const previousDate = adjacentPlanningDate(date, view, -1, local);
  const nextDate = adjacentPlanningDate(date, view, 1, local);
  const clockChange =
    view !== "month" && days.some((day) => hasClockChange(day, local));
  React.useEffect(() => {
    if (state === "ready" && gridViewport.current)
      gridViewport.current.scrollTop = 8 * 64;
  }, [state, start, view]);
  // A new range read (or a retry/refresh) shows loading and closes the open
  // event while rendering (previous-value pattern); the effect only reads.
  const rangeRead = [
    start,
    end,
    local,
    retry,
    refreshKey,
    eventRevision,
    readScope,
    readScope.held,
  ];
  const [lastRangeRead, setLastRangeRead] = React.useState(rangeRead);
  if (
    rangeRead.some((value, index) => !Object.is(value, lastRangeRead[index]))
  ) {
    setLastRangeRead(rangeRead);
    if (local && !readScope.held) {
      if (start && end) setState("loading");
      setSelected(null);
    }
  }
  React.useEffect(() => {
    if (!local || readScope.held || !start || !end) return;
    const controller = new AbortController(),
      id = ++requestId.current;
    fetchPlanningRange(start, end, controller.signal, fetch, 10, {
      owner: readScope.owner,
      admit: readScope.admit,
    })
      .then((result) => {
        if (
          !readScope.held &&
          !controller.signal.aborted &&
          id === requestId.current
        ) {
          setData(result.events);
          setTruncated(result.truncated);
          setState("ready");
          setLoadedAt(Date.now());
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted && id === requestId.current) {
          if (cause instanceof CalendarReadOwnerChanged) readScope.hold();
          else if (!readScope.held) setState("error");
        }
      });
    return () => controller.abort();
  }, [
    start,
    end,
    local,
    retry,
    refreshKey,
    eventRevision,
    readScope,
    readScope.held,
  ]);
  const sourcesRead = [retry, readScope, readScope.held];
  const [lastSourcesRead, setLastSourcesRead] = React.useState(sourcesRead);
  if (
    sourcesRead.some(
      (value, index) => !Object.is(value, lastSourcesRead[index]),
    )
  ) {
    setLastSourcesRead(sourcesRead);
    if (!readScope.held) setSourceState("loading");
  }
  React.useEffect(() => {
    if (readScope.held) return;
    const controller = new AbortController();
    fetchPlanningSources(controller.signal, {
      owner: readScope.owner,
      admit: readScope.admit,
    })
      .then((subscriptions) => {
        if (!readScope.held && !controller.signal.aborted) {
          setSources(subscriptions);
          setSourceState("ready");
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          if (cause instanceof CalendarReadOwnerChanged) readScope.hold();
          else if (!readScope.held) setSourceState("error");
        }
      });
    return () => controller.abort();
  }, [retry, readScope, readScope.held]);
  React.useEffect(() => {
    const refresh = () => setRetry((n) => n + 1);
    window.addEventListener("online", refresh);
    const changed = () => setEventRevision((n) => n + 1);
    window.addEventListener(CALENDAR_CHANGED_EVENT, changed);
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", refresh);
      window.removeEventListener(CALENDAR_CHANGED_EVENT, changed);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  React.useEffect(() => {
    if (selected) dialog.current?.showModal?.();
    else {
      dialog.current?.close?.();
      trigger.current?.focus();
    }
  }, [selected]);
  const options = [
    { id: "all", name: msg("allSources") },
    { id: "local", name: msg("inApp") },
    { id: "connected", name: msg("connected") },
    ...sources.map((s) => ({ id: `ics:${s.id}`, name: s.name })),
  ];
  const sourceName = (e: PlanningEvent) =>
    e.source?.name ||
    (e.source_subscription_id
      ? sources.find((s) => s.id === e.source_subscription_id)?.name ||
        msg("subscribed")
      : e.source_connection_id
        ? msg("connected")
        : msg("inApp"));
  const sourceLabel = (e: PlanningEvent) =>
    e.source_subscription_id || e.source
      ? msg("ics", { source: sourceName(e) })
      : sourceName(e);
  // Events made in this app need no source line ("In-app" under every event
  // was noise); only connected and subscribed calendars are named.
  const isLocalEvent = (e: PlanningEvent) =>
    !e.source_subscription_id && !e.source && !e.source_connection_id;
  const label = options.find((s) => s.id === filter)?.name || msg("selected");
  const format = (d: Date, options: Intl.DateTimeFormatOptions) =>
    d.toLocaleString(locale, {
      ...options,
      ...(!local ? { timeZone: "UTC" } : {}),
    });
  const time = (d: Date) =>
    format(d, {
      hour: "numeric",
      minute: "2-digit",
      ...(clockChange ? { timeZoneName: "short" } : {}),
    });
  const move = (key: string, nextView = view) => {
    if (!planningRange(key, nextView, local)) return;
    void router
      .replace(planningHref(key, nextView), { scroll: false })
      .then((allowed) => {
        if (allowed) {
          setDate(key);
          setView(nextView);
        }
      });
  };
  const filtered = React.useMemo(
    () =>
      data.filter(
        (e) =>
          matchesSource(e, filter) && matchesPerson(participantKeys(e), person),
      ),
    [data, filter, person],
  );
  const overlaps = React.useMemo(
    () => overlappingEvents(filtered, { start, end }),
    [filtered, start, end],
  );
  // All-day events sit in their own strip at the top of a day and never on
  // the hour grid. They belong to calendar days, not to clock times.
  const timed = React.useMemo(
    () => filtered.filter((e) => e.all_day !== true),
    [filtered],
  );
  const allDayOn = (day: Date) =>
    filtered.filter(
      (e) =>
        e.all_day === true &&
        allDayCovers(
          { start: e.start_time, end: e.end_time },
          dayKey(day, local),
        ),
    );
  const timedOn = (day: Date) =>
    timed.filter((e) => segmentEvent(e, day, local));
  const hasVisible = days.some(
    (day) => allDayOn(day).length > 0 || timedOn(day).length > 0,
  );
  const calendarDay = (key: string, options: Intl.DateTimeFormatOptions) =>
    new Date(`${key}T00:00:00Z`).toLocaleDateString(locale, {
      ...options,
      timeZone: "UTC",
    });
  const allDayButton = (e: PlanningEvent) => {
    const span = allDayDays(e.start_time, e.end_time);
    const personColor = e.participants?.find((person) =>
      isMemberColorKey(person.color),
    )?.color;
    return (
      <button
        type="button"
        className={styles.event}
        data-all-day="true"
        data-testid="calendar-all-day-event"
        data-person-color={personColor}
        style={
          personColor && isMemberColorKey(personColor)
            ? ({
                "--event-person-color": MEMBER_COLOR_CSS[personColor],
              } as React.CSSProperties)
            : undefined
        }
        data-calendar-kind={
          e.source_subscription_id || e.source
            ? "subscribed"
            : e.source_connection_id
              ? "connected"
              : "local"
        }
        onClick={(ev) => {
          trigger.current = ev.currentTarget;
          setSelected(e);
        }}
      >
        <span className={styles.eventContent}>
          <span className={styles.allDayLabel}>{msg("allDay")}</span>
          <strong>{e.title}</strong>
          <EventPeopleLine
            className={styles.eventPeople}
            people={e.participants}
            label={msg("eventFor")}
          />
          {e.series_id && (
            <small data-testid="event-repeats">{msg("repeats")}</small>
          )}
          {!isLocalEvent(e) && <small>{sourceLabel(e)}</small>}
          {span && span.first !== span.last && (
            <small>
              {msg("allDayDates", {
                start: calendarDay(span.first, {
                  month: "short",
                  day: "numeric",
                }),
                end: calendarDay(span.last, { month: "short", day: "numeric" }),
              })}
            </small>
          )}
        </span>
      </button>
    );
  };
  const allDayStrip = (day: Date) => {
    const rows = allDayOn(day);
    return rows.length > 0 ? (
      <div
        role="group"
        aria-label={msg("allDay")}
        className={styles.allDayStrip}
        data-testid="calendar-all-day"
      >
        {rows.map((e) => (
          <React.Fragment key={e.id}>{allDayButton(e)}</React.Fragment>
        ))}
      </div>
    ) : null;
  };
  const eventButton = (e: PlanningEvent, day: Date) => {
    if (e.all_day === true) return allDayButton(e);
    const segment = segmentEvent(e, day, local)!;
    // Colour by person: the first person the event is for tints the chip.
    // Names stay visible on the chip, so colour never carries meaning alone.
    const personColor = e.participants?.find((person) =>
      isMemberColorKey(person.color),
    )?.color;
    return (
      <button
        type="button"
        className={styles.event}
        data-person-color={personColor}
        style={
          personColor && isMemberColorKey(personColor)
            ? ({
                "--event-person-color": MEMBER_COLOR_CSS[personColor],
              } as React.CSSProperties)
            : undefined
        }
        data-calendar-kind={
          e.source_subscription_id || e.source
            ? "subscribed"
            : e.source_connection_id
              ? "connected"
              : "local"
        }
        onClick={(ev) => {
          trigger.current = ev.currentTarget;
          setSelected(e);
        }}
      >
        <span className={styles.eventContent}>
          <span>
            {segment.continuesBefore && segment.continuesAfter
              ? msg("continuing")
              : segment.continuesBefore
                ? msg("until", { time: time(segment.end) })
                : segment.continuesAfter
                  ? msg("fromContinues", { time: time(segment.start) })
                  : `${time(segment.start)}${+segment.start !== +segment.end ? ` – ${time(segment.end)}` : ""}`}
          </span>
          <strong>{e.title}</strong>
          <EventPeopleLine
            className={styles.eventPeople}
            people={e.participants}
            label={msg("eventFor")}
          />
          {e.series_id && (
            <small data-testid="event-repeats">{msg("repeats")}</small>
          )}
          {!isLocalEvent(e) && <small>{sourceLabel(e)}</small>}
          {segment.continuesBefore && (
            <small>
              {msg("continuesFrom", {
                time: format(new Date(e.start_time), {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  ...(clockChange ? { timeZoneName: "short" } : {}),
                }),
              })}
            </small>
          )}
          {segment.continuesAfter && (
            <small>
              {msg("continuesTo", {
                time: format(new Date(e.end_time), {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  ...(clockChange ? { timeZoneName: "short" } : {}),
                }),
              })}
            </small>
          )}
        </span>
      </button>
    );
  };
  if (readScope.held) return <CalendarReadHeld />;
  return (
    <div className={styles.planner}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{msg("eyebrow")}</p>
          <h1>
            {format(view === "month" ? dateAt(date, local) : days[0], {
              weekday: view === "day" ? "long" : undefined,
              month: "long",
              day: view === "month" ? undefined : "numeric",
              year: "numeric",
            })}
            {view !== "month" && days.length > 1
              ? ` – ${format(days[days.length - 1], { month: "short", day: "numeric", year: "numeric" })}`
              : ""}
          </h1>
        </div>
        <nav aria-label={msg("view")} className={styles.views}>
          {(["day", "week", "month", "agenda"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              disabled={!planningRange(date, v, local)}
              onClick={() => move(date, v)}
            >
              {msg(v)}
            </button>
          ))}
        </nav>
        <div className={styles.headerActions}>
          {headerAction}
          {canEditEvents && (
            <details
              ref={connectionMenu}
              className={styles.connectionMenu}
              onKeyDown={closeConnectionMenuOnEscape}
            >
              <summary aria-label={msg("calendarMenu")}>
                <span className="hidden sm:inline">{msg("calendarMenu")}</span>
                <span className="sm:hidden">{msg("calendars")}</span>
              </summary>
              <div>
                <p className="px-3 py-2 text-[12px] leading-5 text-label-secondary">
                  {msg("calendarMenuHelp")}
                </p>
                <div className={styles.connectionSources}>
                  <label htmlFor="calendar-menu-source">
                    {msg("calendars")}
                  </label>
                  <select
                    id="calendar-menu-source"
                    aria-label={msg("source")}
                    value={filter}
                    onChange={(event) => {
                      setFilter(event.target.value);
                      closeConnectionMenu();
                    }}
                  >
                    {options.map((source) => (
                      <option key={source.id} value={source.id}>
                        {source.name}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="px-3 py-2 text-[12px] leading-5 text-label-secondary">
                  {calendarSyncAvailable
                    ? msg("connectionHelp")
                    : msg("providerUnavailableHelp")}
                </p>
                {calendarSyncAvailable && (
                  <Link href="/dashboard/settings#calendar-sync">
                    {msg("connectProvider")}
                  </Link>
                )}
                <Link href="/dashboard/settings#calendar-subscriptions">
                  {msg("subscribeLink")}
                </Link>
                <p className="px-3 py-2 text-[12px] leading-5 text-label-secondary">
                  {msg("subscriptionHelp")}
                </p>
              </div>
            </details>
          )}
          <Link
            href={
              view === "day"
                ? `/dashboard/calendar/create?date=${encodeURIComponent(date)}`
                : "/dashboard/calendar/create"
            }
            className="btn-filled"
          >
            {msg("add")}
          </Link>
        </div>
      </header>
      <div className={styles.layout} data-source-menu={canEditEvents}>
        {!canEditEvents && (
          <aside className={styles.sources}>
            <button
              type="button"
              className={styles.sourceToggle}
              aria-expanded={sourcesExpanded}
              aria-controls="calendar-source-options"
              onClick={() => setSourcesExpanded((open) => !open)}
            >
              {msg(sourcesExpanded ? "hideCalendars" : "showCalendars")}
            </button>
            <div
              id="calendar-source-options"
              className={styles.sourceOptions}
              data-expanded={sourcesExpanded}
            >
              <label htmlFor="calendar-source">{msg("calendars")}</label>
              <select
                id="calendar-source"
                aria-label={msg("source")}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {options.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <p>{msg("sourceHelp")}</p>
              <p>{canEditEvents ? msg("parentHelp") : msg("memberHelp")}</p>
            </div>
          </aside>
        )}
        <section className={styles.main} aria-label={msg("range")}>
          {sourceState === "loading" && (
            <p role="status">{msg("loadingSources")}</p>
          )}
          {sourceState === "error" && (
            <p role="alert">
              {msg("sourcesFailed")}{" "}
              <button onClick={() => setRetry((n) => n + 1)}>
                {msg("retrySources")}
              </button>
            </p>
          )}
          <PersonFilter
            className="mb-3"
            people={people}
            value={person}
            onChange={setPerson}
            label={msg("personFilter")}
            everyoneLabel={msg("everyone")}
          />
          <div className={styles.controls}>
            <nav aria-label={msg("changeDates")}>
              <button
                type="button"
                disabled={!planningRange(previousDate, view, local)}
                onClick={() => move(previousDate)}
              >
                {msg("previous")}
              </button>
              <button
                type="button"
                onClick={() => move(dayKey(new Date(), local))}
              >
                {msg("today")}
              </button>
              <button
                type="button"
                disabled={!planningRange(nextDate, view, local)}
                onClick={() => move(nextDate)}
              >
                {msg("next")}
              </button>
            </nav>
            <p>{msg("showing", { source: label })}</p>
            {displayState === "ready" && now !== null && loadedAt !== null && (
              <div className={styles.syncStatus}>
                <UpdatedLine
                  lastSyncAt={loadedAt}
                  now={now}
                  testId="calendar-updated"
                />
                <SyncNotice
                  lastSyncAt={loadedAt}
                  now={now}
                  online={online}
                  what="calendar"
                  canGoStale={false}
                  appBanner
                />
              </div>
            )}
          </div>
          <div
            className={`${styles.calendarBody} ${displayState === "ready" && overlaps.total > 0 ? styles.withOverlaps : ""}`}
          >
            {displayState === "ready" && overlaps.total > 0 && (
              <details
                className={styles.overlaps}
                data-testid="calendar-overlaps"
              >
                <summary>
                  {msg("overlaps")}{" "}
                  <span>
                    {msg(
                      overlaps.total === 1
                        ? "overlapCountOne"
                        : "overlapsCount",
                      { count: overlaps.total.toLocaleString(locale) },
                    )}
                  </span>
                </summary>
                <p>{msg("overlapsHelp")}</p>
                {truncated && <p>{msg("partialHelp")}</p>}
                <ol className={styles.overlapPairs}>
                  {overlaps.pairs.map((pair) => (
                    <li key={JSON.stringify([pair.first.id, pair.second.id])}>
                      <p>
                        <time dateTime={pair.start}>
                          {format(new Date(pair.start), {
                            month: "short",
                            day: "numeric",
                          })}
                          {" · "}
                          {time(new Date(pair.start))}
                        </time>
                        {" – "}
                        <time dateTime={pair.end}>
                          {dayKey(new Date(pair.start), local) !==
                            dayKey(new Date(pair.end), local) &&
                            `${format(new Date(pair.end), { month: "short", day: "numeric" })} · `}
                          {time(new Date(pair.end))}
                        </time>
                      </p>
                      {[pair.first, pair.second].map((event) => (
                        <div key={event.id}>
                          <button
                            key={event.id}
                            type="button"
                            onClick={(ev) => {
                              trigger.current = ev.currentTarget;
                              setSelected(event);
                            }}
                          >
                            <span className="sr-only">
                              {msg("reviewEvent")}{" "}
                            </span>
                            <strong>{event.title}</strong>
                            {!isLocalEvent(event) && (
                              <>
                                {" "}
                                <small>{sourceLabel(event)}</small>
                              </>
                            )}
                          </button>
                          <ScheduleReviewButton
                            scope={{
                              targetId: event.id,
                              range: { start, end },
                              timeZone: local
                                ? Intl.DateTimeFormat().resolvedOptions()
                                    .timeZone
                                : "UTC",
                            }}
                          />
                        </div>
                      ))}
                    </li>
                  ))}
                </ol>
                {overlaps.total > overlaps.pairs.length && (
                  <p>
                    {msg("overlapsMore", {
                      count: (
                        overlaps.total - overlaps.pairs.length
                      ).toLocaleString(locale),
                    })}
                  </p>
                )}
              </details>
            )}
            <div className={styles.schedule}>
              {clockChange && (
                <p role="status" className={styles.note}>
                  {msg("clockChange")}
                </p>
              )}
              {displayState === "unsupported" && (
                <section className={styles.state} role="alert">
                  <h2>{msg("unsupported")}</h2>
                  <p>{msg("unsupportedHelp")}</p>
                </section>
              )}
              {displayState === "loading" && (
                <section className={styles.state} role="status">
                  <h2>
                    {msg(
                      view === "day"
                        ? "loadingDay"
                        : view === "month"
                          ? "loadingMonth"
                          : "loadingWeek",
                    )}
                  </h2>
                  <p>{msg("keeping")}</p>
                </section>
              )}
              {displayState === "error" && (
                <section className={styles.state} role="alert">
                  <h2>{msg("loadFailed")}</h2>
                  <p>{msg("notEmpty")}</p>
                  <button
                    className="btn-filled"
                    onClick={() => setRetry((n) => n + 1)}
                  >
                    {msg("tryAgain")}
                  </button>
                </section>
              )}
              {displayState === "ready" && truncated && (
                <section role="status" className={styles.state}>
                  <h2>{msg("partial")}</h2>
                  <p>{msg("partialHelp")}</p>
                  <button onClick={() => move(date, "day")}>
                    {msg("showDay")}
                  </button>
                </section>
              )}
              {displayState === "ready" && !hasVisible && (
                <section
                  className={
                    view === "agenda" || clockChange
                      ? styles.state
                      : styles.emptyNotice
                  }
                >
                  <h2>
                    {person !== "all"
                      ? msg("emptyPerson", { name: personName })
                      : filter === "all"
                        ? msg("empty")
                        : msg("emptySource")}
                  </h2>
                  <p>
                    {msg("showing", { source: label })}
                    {truncated ? msg("partialSuffix") : ""}
                  </p>
                  {person !== "all" && (
                    <button onClick={() => setPerson("all")}>
                      {msg("showEveryone")}
                    </button>
                  )}
                  {filter !== "all" && (
                    <button onClick={() => setFilter("all")}>
                      {msg("showAll")}
                    </button>
                  )}
                </section>
              )}
              {displayState === "ready" &&
                (view === "month" ? (
                  <>
                    <p className={styles.mobileWeekHint}>
                      {msg("monthScroll")}
                    </p>
                    <div
                      className={styles.monthScroll}
                      tabIndex={0}
                      aria-label={msg("month")}
                    >
                      <div className={styles.monthGrid}>
                        {days.slice(0, 7).map((day) => (
                          <div
                            key={dayKey(day, local)}
                            className={styles.monthWeekday}
                          >
                            {format(day, { weekday: "short" })}
                          </div>
                        ))}
                        {days.map((day) => {
                          // All-day events lead the day and keep a visible label.
                          const rows = [...allDayOn(day), ...timedOn(day)];
                          const key = dayKey(day, local);
                          const outside = key.slice(0, 7) !== date.slice(0, 7);
                          return (
                            <section
                              key={key}
                              className={styles.monthDay}
                              data-outside-month={outside || undefined}
                              aria-label={format(day, {
                                weekday: "long",
                                month: "long",
                                day: "numeric",
                              })}
                            >
                              <h2>
                                <button
                                  type="button"
                                  aria-current={
                                    now && key === dayKey(new Date(now), local)
                                      ? "date"
                                      : undefined
                                  }
                                  onClick={() => move(key, "day")}
                                >
                                  {format(day, { day: "numeric" })}
                                </button>
                              </h2>
                              {rows.slice(0, 2).map((event) => (
                                <React.Fragment key={event.id}>
                                  {eventButton(event, day)}
                                </React.Fragment>
                              ))}
                              {rows.length > 2 && (
                                <button
                                  type="button"
                                  className={styles.monthMore}
                                  onClick={() => move(key, "day")}
                                >
                                  {msg("monthMore", { count: rows.length - 2 })}
                                </button>
                              )}
                            </section>
                          );
                        })}
                      </div>
                    </div>
                  </>
                ) : view === "agenda" || clockChange ? (
                  <div className={styles.agenda}>
                    {days.map((day) => (
                      <section key={dayKey(day, local)}>
                        <h2>
                          {format(day, {
                            weekday: "long",
                            month: "long",
                            day: "numeric",
                          })}
                        </h2>
                        {allDayStrip(day)}
                        {timedOn(day).map((e) => (
                          <React.Fragment key={e.id}>
                            {eventButton(e, day)}
                          </React.Fragment>
                        ))}
                        {allDayOn(day).length === 0 &&
                          timedOn(day).length === 0 && <p>{msg("emptyDay")}</p>}
                      </section>
                    ))}
                  </div>
                ) : (
                  <>
                    {view === "week" && (
                      <p
                        className={styles.mobileWeekHint}
                        id="calendar-week-scroll-help"
                      >
                        {msg("scrollWeek")}
                      </p>
                    )}
                    {days.some((day) => allDayOn(day).length > 0) && (
                      <section
                        className={styles.allDaySection}
                        aria-label={msg("allDay")}
                      >
                        <h2>{msg("allDay")}</h2>
                        {days.map((day) =>
                          allDayOn(day).length > 0 ? (
                            <div key={dayKey(day, local)}>
                              {view === "week" && (
                                <h3>
                                  {format(day, {
                                    weekday: "long",
                                    month: "long",
                                    day: "numeric",
                                  })}
                                </h3>
                              )}
                              {allDayStrip(day)}
                            </div>
                          ) : null,
                        )}
                      </section>
                    )}
                    <div
                      ref={gridViewport}
                      aria-describedby={
                        view === "week"
                          ? "calendar-week-scroll-help"
                          : undefined
                      }
                      className={styles.gridScroll}
                      tabIndex={0}
                      aria-label={msg("timed")}
                    >
                      <div
                        className={styles.grid}
                        style={{
                          gridTemplateColumns: `3.5rem ${days.map((day) => `minmax(${Math.max(110, layoutDayEvents(timed, day, local).lanes * 52)}px,1fr)`).join(" ")}`,
                        }}
                      >
                        <div className={styles.hours}>
                          <span>{msg("time")}</span>
                          {Array.from({ length: 24 }, (_, h) => (
                            <span key={h}>
                              {new Date(
                                Date.UTC(2026, 0, 1, h),
                              ).toLocaleTimeString(locale, {
                                hour: "numeric",
                                timeZone: "UTC",
                              })}
                            </span>
                          ))}
                        </div>
                        {days.map((day) => {
                          const layout = layoutDayEvents(timed, day, local);
                          return (
                            <section
                              className={styles.dayColumn}
                              key={dayKey(day, local)}
                            >
                              <h2
                                aria-label={format(day, {
                                  weekday: "short",
                                  day: "numeric",
                                })}
                                aria-current={
                                  local &&
                                  now !== null &&
                                  dayKey(day, local) ===
                                    dayKey(new Date(now), true)
                                    ? "date"
                                    : undefined
                                }
                              >
                                <span className={styles.weekday}>
                                  {format(day, { weekday: "short" })}
                                </span>
                                <span className={styles.dayNumber}>
                                  {format(day, { day: "numeric" })}
                                </span>
                              </h2>
                              <div
                                className={styles.dayGrid}
                                style={{
                                  gridTemplateColumns: `repeat(${layout.lanes},minmax(0,1fr))`,
                                }}
                              >
                                {layout.items.map((item) => (
                                  <div
                                    key={item.event.id}
                                    className={styles.slot}
                                    style={{
                                      gridRow: `${item.startRow} / ${item.endRow}`,
                                      gridColumn: `${item.column} / span ${item.span}`,
                                    }}
                                  >
                                    {eventButton(item.event, day)}
                                  </div>
                                ))}
                              </div>
                            </section>
                          );
                        })}
                      </div>
                    </div>
                    {days.some(
                      (day) =>
                        layoutDayEvents(timed, day, local).lateEvents.length >
                        0,
                    ) && (
                      <section
                        className={styles.agenda}
                        aria-label={msg("late")}
                      >
                        <h2>{msg("late")}</h2>
                        <p>{msg("lateHelp")}</p>
                        {days.map((day) => {
                          const lateEvents = layoutDayEvents(
                            timed,
                            day,
                            local,
                          ).lateEvents;
                          return lateEvents.length > 0 ? (
                            <section key={dayKey(day, local)}>
                              <h3>
                                {format(day, {
                                  weekday: "long",
                                  month: "long",
                                  day: "numeric",
                                })}
                              </h3>
                              {lateEvents.map((e) => (
                                <React.Fragment key={e.id}>
                                  {eventButton(e, day)}
                                </React.Fragment>
                              ))}
                            </section>
                          ) : null;
                        })}
                      </section>
                    )}
                  </>
                ))}
              <p className={styles.note}>
                {msg("timesHelp", {
                  zone: local
                    ? Intl.DateTimeFormat().resolvedOptions().timeZone
                    : msg("loadingZone"),
                })}
              </p>
            </div>
          </div>
        </section>
      </div>
      {selected && (
        <dialog
          ref={dialog}
          open={
            typeof HTMLDialogElement === "undefined" ||
            !HTMLDialogElement.prototype.showModal
              ? true
              : undefined
          }
          className={styles.details}
          aria-labelledby="event-detail-title"
          onCancel={() => setSelected(null)}
        >
          <h2 id="event-detail-title">{selected.title}</h2>
          {selected.all_day === true ? (
            <p data-testid="event-detail-all-day">
              {(() => {
                const span = allDayDays(selected.start_time, selected.end_time);
                const long: Intl.DateTimeFormatOptions = {
                  weekday: "long",
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                };
                if (!span) return msg("allDay");
                return `${span.first === span.last ? calendarDay(span.first, long) : msg("allDayDates", { start: calendarDay(span.first, long), end: calendarDay(span.last, long) })} · ${msg("allDay")}`;
              })()}
            </p>
          ) : (
            <p>
              <time dateTime={selected.start_time}>
                {format(new Date(selected.start_time), {
                  weekday: "long",
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  timeZoneName: "short",
                })}
              </time>{" "}
              –{" "}
              <time dateTime={selected.end_time}>
                {format(new Date(selected.end_time), {
                  weekday: "long",
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  timeZoneName: "short",
                })}
              </time>
            </p>
          )}
          {!!selected.participants?.length && (
            <p>
              {msg("eventFor")}{" "}
              <EventPeopleLine people={selected.participants} label="" />
            </p>
          )}
          {!isLocalEvent(selected) && <p>{sourceLabel(selected)}</p>}
          {selected.location && <p>{selected.location}</p>}
          {selected.description && (
            <p className={styles.description}>{selected.description}</p>
          )}
          {(selected.source_subscription_id || selected.source) && (
            <p>{msg("readOnly")}</p>
          )}
          {selected.recurrence && <p>{msg("recurrence")}</p>}
          {selected.series_id && <p>{msg("repeatsDetail")}</p>}
          <div className={styles.detailActions}>
            <button onClick={() => setSelected(null)}>{msg("close")}</button>
            <PreparationButton
              location={{
                eventId: selected.id,
                timeZone: local
                  ? Intl.DateTimeFormat().resolvedOptions().timeZone
                  : "UTC",
              }}
              beforeOpen={() => {
                dialog.current?.close?.();
                setSelected(null);
              }}
            />
            {selected.all_day !== true && (
              <ScheduleReviewButton
                scope={{
                  targetId: selected.id,
                  range: { start, end },
                  timeZone: local
                    ? Intl.DateTimeFormat().resolvedOptions().timeZone
                    : "UTC",
                }}
                beforeOpen={() => {
                  dialog.current?.close?.();
                  setSelected(null);
                }}
              />
            )}
            {canEditEvents &&
              !selected.source_subscription_id &&
              !selected.source && (
                <Link
                  className="btn-filled"
                  href={`/dashboard/calendar/edit?id=${encodeURIComponent(selected.id)}`}
                  onClick={() => {
                    // Native modal dialogs occupy the browser top layer. Close
                    // details before an intercepted edit sheet opens above the page.
                    dialog.current?.close?.();
                    setSelected(null);
                  }}
                >
                  {msg("edit")}
                </Link>
              )}
          </div>
        </dialog>
      )}
    </div>
  );
}
