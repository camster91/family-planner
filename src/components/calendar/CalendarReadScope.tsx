"use client";
import * as React from "react";
import { calendarOwnerSchema, sameCalendarOwner, type CalendarReadOwner } from "@/lib/calendar-read-owner";
import { useCoreTranslation } from "@/i18n/core";
import { calendarPageMessages } from "@/i18n/calendar-page";

export type CalendarReadScope = {
  owner: CalendarReadOwner | null;
  held: boolean;
  admit: (owner: CalendarReadOwner) => boolean;
  hold: () => void;
};
/** One mounted read scope shared by range/source reads and the page shell.
 * Retirement is sticky. Only a deliberate document reload starts a new scope.
 * This is not a mutation receipt or a session credential. */
export function useCalendarReadScope(initialOwner?: CalendarReadOwner): CalendarReadScope {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  const [scope] = React.useState(() => createReadScope(initialOwner, redraw));
  // Server navigation/refresh may replace props while keeping this client
  // instance. Mask the old page in this render, before effects or a new fetch.
  scope.observe(initialOwner);
  return scope;
}

function createReadScope(
  initialOwner: CalendarReadOwner | undefined,
  redraw: () => void,
): CalendarReadScope & { observe: (owner?: CalendarReadOwner) => void } {
  const parsed = calendarOwnerSchema.safeParse(initialOwner);
  let owner: CalendarReadOwner | null = parsed.success ? Object.freeze(parsed.data) : null;
  let held = initialOwner !== undefined && !parsed.success;
  let bootstrapped = initialOwner !== undefined;
  const scope = {
    get owner() { return owner; },
    get held() { return held; },
    hold() { if (!held) { held = true; redraw(); } },
    admit(next: CalendarReadOwner) {
      if (held) return false;
      if (owner && !sameCalendarOwner(owner, next)) { scope.hold(); return false; }
      owner ??= Object.freeze({ ...next });
      return true;
    },
    observe(next?: CalendarReadOwner) {
      if (!bootstrapped && next === undefined) return;
      const read = calendarOwnerSchema.safeParse(next);
      if (!read.success || (owner && !sameCalendarOwner(owner, read.data))) held = true;
      else owner ??= Object.freeze(read.data);
      bootstrapped = true;
    },
  };
  return scope;
}

export function CalendarReadHeld() {
  const { t } = useCoreTranslation();
  const alert = React.useRef<HTMLParagraphElement>(null);
  React.useEffect(() => { alert.current?.focus(); }, []);
  return <section className="p-4 space-y-3">
    <p role="alert" tabIndex={-1} ref={alert}>{t("ownerHeld", undefined, calendarPageMessages)}</p>
    <button type="button" className="btn-tinted min-h-[44px]" onClick={() => window.location.reload()}>
      {t("reloadCalendar", undefined, calendarPageMessages)}
    </button>
  </section>;
}
