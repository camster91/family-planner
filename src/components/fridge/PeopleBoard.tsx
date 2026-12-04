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
import { CalendarDays, ChevronRight } from "lucide-react";
import type { BoardChore, BoardEvent, BoardMember } from "@/app/dashboard/today/today-board-data";
import { MEMBER_COLOR_CSS, type MemberColorKey } from "@/lib/member-colors";
import { useTodayBoardText } from "@/i18n/today-board";
import { useDisplayLocale } from "@/components/ui/use-display-locale";
import { Glyph } from "@/components/ui/glyph";
import { cn } from "@/lib/utils";
import { ChoreRow, Monogram } from "./regions";
import { formatTime, type PersonChores } from "./board-model";
import { peopleDay, type PeopleColumn, type PlacedEvent } from "./people-day";
import {
  emptyTextClass,
  headerLinkClass,
  metaTextClass,
  regionClass,
  regionTitleClass,
} from "./styles";

function hourLabel(hour: number, locale: string): string {
  const d = new Date(2000, 0, 1, hour % 24, 0, 0, 0);
  return d.toLocaleTimeString(locale, { hour: "numeric" });
}

function EventBlock({
  placed,
  color,
  ownerName,
  locale,
}: {
  placed: PlacedEvent;
  color: MemberColorKey | null;
  ownerName: string | null;
  locale: string;
}) {
  const { event, top, height, lane, lanes } = placed;
  const width = 100 / lanes;
  return (
    <li
      data-testid="people-event"
      className={cn(
        "absolute overflow-hidden rounded-[var(--radius-md)] px-2 py-1 md:px-2.5",
        color ? "text-white" : "border border-[var(--surface-separator)] bg-[var(--surface-fill)] text-label-primary",
      )}
      style={{
        top: `${top}%`,
        height: `max(${height}%, 2.75rem)`,
        left: `calc(${lane * width}% + 2px)`,
        width: `calc(${width}% - 4px)`,
        ...(color ? { backgroundColor: MEMBER_COLOR_CSS[color] } : {}),
      }}
    >
      <p className="text-[13px] font-semibold leading-tight opacity-90 tabular-nums md:text-[14px] 2xl:text-[17px]">
        {formatTime(event.start, locale)}
      </p>
      <p className="break-words text-[15px] font-bold leading-tight md:text-[17px] 2xl:text-[21px]">
        {event.title}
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
    <div className="flex min-h-[48px] min-w-0 items-center gap-2.5">
      {column.member ? (
        <Monogram name={name} color={column.member.color} />
      ) : (
        <Glyph color="family" size="md">
          <CalendarDays className="h-5 w-5" aria-hidden="true" />
        </Glyph>
      )}
      <h3 className="min-w-0 truncate text-[19px] font-bold leading-tight text-label-primary md:text-[21px] 2xl:text-[26px]">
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
}) {
  const text = useTodayBoardText();
  const locale = useDisplayLocale();
  const day = React.useMemo(
    () => peopleDay(events, members, now, dayKey),
    [events, members, now, dayKey],
  );
  const choresByMember = new Map(chores.map((p) => [p.member.id, p]));
  const hours = Array.from(
    { length: day.endHour - day.startHour },
    (_, i) => day.startHour + i,
  );
  const columnName = (column: PeopleColumn) =>
    column.member
      ? (names.get(column.member.id) ?? column.member.name)
      : text("everyone");
  const gridStyle = {
    gridTemplateColumns: `3rem repeat(${day.columns.length}, minmax(9.5rem, 1fr))`,
  };

  return (
    <section
      aria-labelledby="board-people-title"
      data-testid="region-people"
      className={cn(
        regionClass,
        "flex min-h-0 flex-col gap-3 lg:landscape:h-full md:portrait:h-full",
      )}
    >
      <h2 id="board-people-title" className={cn(regionTitleClass, "flex min-h-[48px] items-center")}>
        {calendarHref ? (
          <Link href={calendarHref} className={headerLinkClass}>
            <span>{text("peopleTitle")}</span>
            <span className="sr-only">, {text("openCalendar")}</span>
            <ChevronRight className="h-6 w-6 shrink-0 text-label-secondary" aria-hidden="true" />
          </Link>
        ) : (
          text("peopleTitle")
        )}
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
                  {who.name}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}

      {/* Wide households scroll sideways on a narrow screen; the fridge fits five people. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
        <div className="grid min-w-max gap-x-3 lg:min-w-0" style={gridStyle}>
          <span aria-hidden="true" />
          {day.columns.map((column) => (
            <ColumnHeader key={column.member?.id ?? "everyone"} column={column} name={columnName(column)} />
          ))}
        </div>

        <div
          data-testid="people-timeline"
          className="relative mt-2 grid h-[26rem] min-w-max gap-x-3 lg:min-w-0 lg:landscape:h-auto lg:landscape:min-h-[14rem] lg:landscape:flex-1 md:portrait:h-auto md:portrait:min-h-[16rem] md:portrait:flex-1"
          style={gridStyle}
        >
          <ol aria-hidden="true" className="relative">
            {hours.map((hour) => (
              <li
                key={hour}
                className="absolute left-0 -translate-y-1/2 text-[12px] font-semibold tabular-nums text-label-secondary first:translate-y-0 md:text-[13px] 2xl:text-[16px]"
                style={{ top: `${((hour - day.startHour) / (day.endHour - day.startHour)) * 100}%` }}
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
                <ol aria-label={text("personDay", { name })} className="absolute inset-0">
                  {column.events.map((placed) => (
                    <EventBlock
                      key={placed.event.id}
                      placed={placed}
                      color={column.member?.color ?? null}
                      ownerName={column.member ? name : null}
                      locale={locale}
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

        <div className="mt-3 grid min-w-max gap-x-3 lg:min-w-0 lg:landscape:max-h-[40%] lg:landscape:overflow-y-auto" style={gridStyle}>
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
