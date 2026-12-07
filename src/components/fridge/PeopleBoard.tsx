"use client";

/**
 * Fridge "by person" layout: one column per household member with today's
 * events on an hour timeline and their chores underneath, plus a shared
 * "Everyone" column for events that are not for anyone in particular.
 *
 * Chosen by a parent in the board settings (`display.view`). Uses the same
 * snapshot, chore rows and tick actions as the card grid; it only arranges
 * them differently. Colour is decoration: every block and column also carries
 * the person's name in text.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays } from "lucide-react";
import type { BoardChore, BoardEvent, BoardMember } from "@/app/dashboard/today/today-board-data";
import { MEMBER_COLOR_CSS, type MemberColorKey } from "@/lib/member-colors";
import { useTodayBoardText } from "@/i18n/today-board";
import { useDisplayLocale } from "@/components/ui/use-display-locale";
import { Glyph } from "@/components/ui/glyph";
import { cn } from "@/lib/utils";
import { ChoreRow, Monogram } from "./regions";
import { firstName, formatTime, type PersonChores } from "./board-model";
import { MAX_PEOPLE_COLUMNS, peopleDay, type PeopleColumn, type PlacedEvent } from "./people-day";
import {
  emptyTextClass,
  headerLinkClass,
  metaTextClass,
  regionClass,
} from "./styles";

/**
 * Shortest an event block is drawn: one line of time and title, so it follows
 * the type size (`--people-min-block` on the timeline): 22px, under an hour's
 * height on the smallest fridge timeline (about 23px), so hourly back-to-back
 * events stay in one lane; 30px on the 1920 hub, whose 19px text needs it.
 * The board measures the value it renders and places lanes with the same one.
 */
const MIN_BLOCK_CLASS = "[--people-min-block:1.375rem] 2xl:[--people-min-block:1.875rem]";

/** `--people-min-block` as rendered on `el`, in px (0 when unreadable). */
function readMinBlockPx(el: HTMLElement): number {
  const raw = getComputedStyle(el).getPropertyValue("--people-min-block").trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  if (!raw.endsWith("rem")) return value;
  return value * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
}

function hourLabel(hour: number, locale: string): string {
  const d = new Date(2000, 0, 1, hour % 24, 0, 0, 0);
  return d.toLocaleTimeString(locale, { hour: "numeric" });
}

function EventBlock({
  placed,
  color,
  ownerName,
  locale,
  pxPerHour,
  minBlockPx,
}: {
  placed: PlacedEvent;
  color: MemberColorKey | null;
  ownerName: string | null;
  locale: string;
  /** Measured timeline scale; 0 until the board has measured itself. */
  pxPerHour: number;
  /** Measured minimum block height (one line); 0 until measured. */
  minBlockPx: number;
}) {
  const { event, top, height, lane, lanes } = placed;
  const width = 100 / lanes;
  // A block too short for two lines (or a narrow side-by-side lane) shows
  // time and title on one line, cut with an ellipsis, never a half line.
  const hours = (new Date(event.end).getTime() - new Date(event.start).getTime()) / (60 * 60 * 1000);
  const lineBox = minBlockPx > 0 ? minBlockPx : 22;
  const drawnPx = Math.max(pxPerHour > 0 ? hours * pxPerHour : hours * 25, lineBox);
  // Two lines (time over title) need about two one-line boxes.
  const short = lanes > 1 || drawnPx < 2 * lineBox;
  // Taller blocks get as many title lines as their height holds.
  const titleLines = drawnPx < 3 * lineBox ? "line-clamp-1" : drawnPx < 4 * lineBox ? "line-clamp-2" : "line-clamp-3";
  return (
    <li
      data-testid="people-event"
      className={cn(
        "absolute overflow-hidden rounded-[var(--radius-md)] px-2 py-0.5 md:px-2.5",
        color ? "text-white" : "border border-[var(--surface-separator)] bg-[var(--surface-fill)] text-label-primary",
      )}
      style={{
        top: `${top}%`,
        height: `max(${height}%, var(--people-min-block))`,
        left: `calc(${lane * width}% + 2px)`,
        width: `calc(${width}% - 4px)`,
        ...(color ? { backgroundColor: MEMBER_COLOR_CSS[color] } : {}),
      }}
    >
      {/* A short block puts time and title on one line so the title still shows;
          a longer one gives the time its own line above the title. */}
      <p
        className={cn(
          "text-[14px] font-bold leading-tight md:text-[15px] 2xl:text-[19px]",
          short && "truncate",
        )}
      >
        <span
          className={cn(
            "whitespace-nowrap text-[12px] font-semibold tabular-nums opacity-90 md:text-[13px] 2xl:text-[16px]",
            short ? "mr-1.5" : "block",
          )}
        >
          {formatTime(event.start, locale)}
        </span>
        {short ? event.title : <span className={cn("block break-words", titleLines)}>{event.title}</span>}
        {ownerName && <span className="sr-only">, {ownerName}</span>}
      </p>
    </li>
  );
}

function ColumnHeader({
  column,
  name,
}: {
  column: PeopleColumn;
  name: string;
}) {
  return (
    <div className="flex min-h-[48px] min-w-0 items-center gap-2.5 md:portrait:flex-col md:portrait:items-start md:portrait:gap-1">
      {column.member ? (
        <Monogram name={name} color={column.member.color} />
      ) : (
        <Glyph color="family" size="md">
          <CalendarDays className="h-5 w-5" aria-hidden="true" />
        </Glyph>
      )}
      <h3 className="min-w-0 max-w-full truncate text-[19px] font-bold leading-tight text-label-primary md:text-[21px] 2xl:text-[26px]">
        {name}
      </h3>
    </div>
  );
}

export function PeopleBoard({
  events,
  members,
  names,
  chores,
  now,
  dayKey,
  calendarHref,
  choresHref,
  onTick,
  canTick,
  defaultHours,
}: {
  events: BoardEvent[];
  /** Household order, with board colours resolved. */
  members: BoardMember[];
  /** Display names by member id (first names, "Maya R." when two share one). */
  names: Map<string, string>;
  /** Open and done chores per person, from `choresDueTodayByPerson`. */
  chores: PersonChores[];
  now: Date;
  dayKey: string;
  calendarHref: string | null;
  choresHref: string | null;
  onTick?: ((chore: BoardChore) => void) | null;
  canTick?: (chore: BoardChore) => boolean;
  /** Hours the timeline starts from before fitting events (shorter on portrait). */
  defaultHours?: { start: number; end: number };
}) {
  const text = useTodayBoardText();
  const locale = useDisplayLocale();
  // The timeline's drawn height, so events closer together than a block's
  // minimum height get side-by-side lanes instead of painting over each other.
  const timelineRef = React.useRef<HTMLDivElement>(null);
  const [minBlockPx, setMinBlockPx] = React.useState(0);
  const [timelinePx, setTimelinePx] = React.useState(0);
  React.useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    setMinBlockPx(readMinBlockPx(el));
    setTimelinePx(el.getBoundingClientRect().height);
    if (typeof ResizeObserver !== "function") return;
    // A resize can cross the 2xl breakpoint, which changes the minimum too.
    const observer = new ResizeObserver(([entry]) => {
      setTimelinePx(entry.contentRect.height);
      setMinBlockPx(readMinBlockPx(el));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const day = React.useMemo(() => {
    const byTime = peopleDay(events, members, now, dayKey, MAX_PEOPLE_COLUMNS, defaultHours);
    if (timelinePx <= 0 || minBlockPx <= 0) return byTime;
    const pxPerHour = timelinePx / (byTime.endHour - byTime.startHour);
    return peopleDay(events, members, now, dayKey, MAX_PEOPLE_COLUMNS, defaultHours, minBlockPx / pxPerHour);
  }, [events, members, now, dayKey, defaultHours, timelinePx, minBlockPx]);
  const choresByMember = new Map(chores.map((p) => [p.member.id, p]));
  // Every timed event is in "Everyone": the household is not using people on
  // events, so say how to fill the person columns instead of leaving them blank.
  const everyoneOnly =
    day.columns.some((c) => c.member === null && c.events.length > 0) &&
    day.columns.every((c) => c.member === null || c.events.length === 0);
  // Every other hour on a long day, and none at the very top edge, so the
  // labels never touch.
  const span = day.endHour - day.startHour;
  const step = span > 10 ? 2 : 1;
  const hours = Array.from({ length: span }, (_, i) => day.startHour + i).filter(
    (hour) => hour > day.startHour && (hour - day.startHour) % step === 0,
  );
  const columnName = (column: PeopleColumn) =>
    column.member
      ? (names.get(column.member.id) ?? column.member.name)
      : text("everyone");
  // Narrow screens scroll sideways with readable columns; the fridge hub
  // fits every column on screen (--people-col-min drops to 0).
  // When "Everyone" holds every event it gets twice the width, so its titles
  // are readable rather than cut to a word.
  const everyoneWidth = everyoneOnly ? "2fr" : "1fr";
  const gridStyle = {
    gridTemplateColumns: `var(--people-gutter) ${day.columns
      .map((c) => `minmax(var(--people-col-min), ${c.member ? "1fr" : everyoneWidth})`)
      .join(" ")}`,
  };
  const gridClass =
    "grid min-w-max gap-x-2 [--people-gutter:2.75rem] [--people-col-min:9.5rem] md:gap-x-3 2xl:[--people-gutter:3.75rem] lg:landscape:min-w-0 lg:landscape:[--people-col-min:0px] md:portrait:min-w-0 md:portrait:[--people-col-min:0px]";

  return (
    <section
      aria-labelledby="board-people-title"
      data-testid="region-people"
      className={cn(
        regionClass,
        "flex min-h-0 flex-col gap-3 lg:landscape:h-full md:portrait:h-full",
      )}
    >
      {/* The timeline needs the height, so the title is for screen readers;
          the calendar link moves to the corner of the column headings. */}
      <h2 id="board-people-title" className="sr-only">
        {text("peopleTitle")}
      </h2>

      {day.allDay.length > 0 && (
        <ul
          data-testid="people-all-day"
          aria-label={text("allDay")}
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-[var(--surface-fill-secondary)] px-3 py-2"
        >
          <li aria-hidden="true" className="text-[13px] font-bold uppercase tracking-wider text-label-secondary md:text-[14px]">
            {text("allDay")}
          </li>
          {day.allDay.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-2 text-[17px] font-semibold text-label-primary md:text-[19px] 2xl:text-[22px]">
              {e.title}
              {e.forPeople?.map((who, i) => (
                <span
                  key={`${i}:${who.name}`}
                  className="rounded-full px-2.5 py-0.5 text-[13px] font-bold text-white md:text-[14px]"
                  style={{ backgroundColor: MEMBER_COLOR_CSS[who.color] }}
                >
                  {firstName(who.name)}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}

      {/* Wide households scroll sideways on a narrow screen; the fridge fits five people. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
        <div className={gridClass} style={gridStyle}>
          {calendarHref ? (
            <Link href={calendarHref} className={cn(headerLinkClass, "justify-center text-label-secondary")}>
              <CalendarDays className="h-6 w-6" aria-hidden="true" />
              <span className="sr-only">{text("openCalendar")}</span>
            </Link>
          ) : (
            <span aria-hidden="true" />
          )}
          {day.columns.map((column) => (
            <ColumnHeader key={column.member?.id ?? "everyone"} column={column} name={columnName(column)} />
          ))}
        </div>

        <div
          ref={timelineRef}
          data-testid="people-timeline"
          className={cn(
            gridClass,
            MIN_BLOCK_CLASS,
            "relative mt-2 h-[26rem] lg:landscape:h-auto lg:landscape:min-h-[12rem] lg:landscape:flex-1 md:portrait:h-auto md:portrait:min-h-[16rem] md:portrait:flex-1",
          )}
          style={gridStyle}
        >
          <ol aria-hidden="true" className="relative">
            {hours.map((hour) => (
              <li
                key={hour}
                className="absolute left-0 -translate-y-1/2 whitespace-nowrap text-[12px] font-semibold tabular-nums text-label-secondary md:text-[13px] 2xl:text-[16px]"
                style={{ top: `${((hour - day.startHour) / span) * 100}%` }}
              >
                {hourLabel(hour, locale)}
              </li>
            ))}
          </ol>
          {day.columns.map((column) => {
            const name = columnName(column);
            return (
              <div
                key={column.member?.id ?? "everyone"}
                className="relative overflow-hidden rounded-[var(--radius-md)] border border-[var(--surface-separator)] bg-[var(--surface-base)]"
              >
                {/* Inside the column, so it takes no height from the timeline. */}
                {everyoneOnly && !column.member && (
                  <p
                    data-testid="people-hint"
                    className="absolute inset-x-2 bottom-2 text-[12px] leading-snug text-label-secondary md:text-[13px] 2xl:text-[16px]"
                  >
                    {text("peopleHint")}
                  </p>
                )}
                <ol aria-label={text("personDay", { name })} className="absolute inset-0">
                  {column.events.map((placed) => (
                    <EventBlock
                      key={placed.event.id}
                      placed={placed}
                      color={column.member?.color ?? null}
                      ownerName={column.member ? name : null}
                      locale={locale}
                      pxPerHour={timelinePx > 0 ? timelinePx / span : 0}
                      minBlockPx={minBlockPx}
                    />
                  ))}
                </ol>
              </div>
            );
          })}
          {day.nowAt !== null && (
            <div
              data-testid="people-now"
              aria-hidden="true"
              className="pointer-events-none absolute left-[2.5rem] right-0 h-[3px] rounded-full bg-[var(--brand-clay-coral)]"
              style={{ top: `${day.nowAt}%` }}
            />
          )}
        </div>

        {/* Chores keep a bounded strip so the timeline gets the height; a long
            list scrolls inside it (the strip is keyboard-reachable). */}
        <div
          tabIndex={0}
          aria-label={text("choresToday")}
          className={cn(
            gridClass,
            "mt-3 shrink-0 lg:landscape:max-h-[11.5rem] lg:landscape:overflow-y-auto md:portrait:max-h-[10rem] md:portrait:overflow-y-auto 2xl:landscape:max-h-[15rem]",
            // Narrow columns: hyphenate long words instead of breaking them
            // anywhere ("bedroo / m"), and a size smaller on portrait.
            "[&_[data-testid=board-chore]]:hyphens-auto [&_[data-testid=board-chore]]:[overflow-wrap:normal] md:portrait:[&_[data-testid=board-chore]]:text-[16px] lg:landscape:[&_[data-testid=board-chore]]:text-[16px] 2xl:landscape:[&_[data-testid=board-chore]]:text-[20px]",
          )}
          style={gridStyle}
        >
          <span aria-hidden="true" />
          {day.columns.map((column) => {
            if (!column.member) return <span key="everyone" aria-hidden="true" />;
            const name = columnName(column);
            const mine = choresByMember.get(column.member.id);
            return (
              <div key={column.member.id} data-testid="people-chores" className="min-w-0">
                {mine && mine.open.length > 0 ? (
                  <ul aria-label={name} className="space-y-1">
                    {mine.open.map((c) => (
                      <ChoreRow key={c.id} chore={c} name={name} onTick={onTick} canTick={canTick} />
                    ))}
                  </ul>
                ) : (
                  <p className={cn(emptyTextClass, "py-2")}>
                    {mine && mine.doneCount > 0 ? text("allDoneToday") : text("nothingToDo")}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {day.hiddenMembers > 0 && (
        <p className={metaTextClass}>
          {choresHref ? (
            <Link href={choresHref} className={headerLinkClass}>
              {text("morePeople", { count: day.hiddenMembers })}
            </Link>
          ) : (
            text("morePeople", { count: day.hiddenMembers })
          )}
        </p>
      )}
    </section>
  );
}
