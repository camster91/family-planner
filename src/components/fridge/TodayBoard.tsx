"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useOnline } from "@/components/ui/use-online";
import { useDisplayLocale } from "@/components/ui/use-display-locale";
import { useTodayBoardText } from "@/i18n/today-board";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CalendarRange,
  Images,
  Maximize2,
  Minimize2,
  ShoppingCart,
  SlidersHorizontal,
  UtensilsCrossed,
} from "lucide-react";
import type {
  BoardDisplayData,
  BoardPhoto,
  TodayBoardData,
} from "@/app/dashboard/today/today-board-data";
import type { TodayStarts } from "@/app/dashboard/today/get-started-data";
import { canCreateList } from "@/lib/role-capabilities";
import { canRoleAccessPath } from "@/lib/kid-access";
import { mealDayHref } from "@/lib/meal-navigation";
import { COMING_UP_DAYS } from "@/lib/board-constants";
import { DEFAULT_BOARD_DISPLAY, type AmbientState } from "@/lib/ambient";
import {
  choresDueTodayByPerson,
  comingUp,
  comingUpSummary,
  dinnerOn,
  dinnerTitle,
  eventsLeftToday,
  formatLongDate,
  memberDisplayNames,
  formatTime,
  localDayKey,
  memberColors,
  nextEvent,
  weatherView,
  itemsToUseSoon,
  type NextEventView,
  type UseSoonEntry,
  type WeatherView,
} from "./board-model";
import { useIdleCover } from "./use-idle-cover";
import { SyncAnnouncer, SyncNotice, UpdatedLine, useNow } from "./sync-status";
import { useBoardSync } from "./use-board-sync";
import {
  ChoresRegion,
  ComingUpRegion,
  DinnerRegion,
  EmptyRegionLine,
  GroceriesRegion,
  RegionLine,
  ScheduleRegion,
  areaClass,
  emptyLineActionClass,
  type BoardPerson,
} from "./regions";
import { actionLinkClass, regionClass } from "./styles";
import TodayControls, { todayMenuItemClass } from "./TodayControls";
import { useDisplayPreferences } from "@/components/providers/display-preferences-provider";
import type { TodaySection } from "@/lib/personal-layout";
import { usePersonalLayoutShellText } from "@/i18n/personal-layout-shell";
import DisplayPreferencesStatus from "@/components/account/DisplayPreferencesStatus";
import personalStyles from "./personal-today.module.css";
import { PersonQueueStorageRecovery } from "./PersonQueueStorageRecovery";
import { NextUpRegion } from "./NextUpRegion";
import { PeopleBoard } from "./PeopleBoard";
import { PORTRAIT_TIMELINE_HOURS } from "./people-day";
import { useBoardTiles, type BoardActions } from "./board-actions";
import { usePersonBoardActions } from "./use-person-board-actions";

/** Keep optional inventory presentation out of the initial Today bundle. */
function createUseSoonRegion() {
  return React.lazy(async () => {
    const useSoonModule = await import("./use-soon-region");
    return { default: useSoonModule.UseSoonRegion };
  });
}

/**
 * Only a household without any grocery list sees "Create a grocery list", so
 * the button stays out of the board's initial JavaScript until it is shown.
 */
const LazyCreateGroceryListButton = React.lazy(async () => {
  const buttonModule = await import(
    "@/components/dashboard/CreateGroceryListButton"
  );
  return { default: buttonModule.CreateGroceryListButton };
});

/** Keep the Today layout editor out of the board's initial JavaScript. */
const LazyTodayLayoutEditor = React.lazy(() => import("./TodayLayoutEditor"));

// Hardware-only behavior is needed only while a fridge surface is mounted.
const LazyFridgeWakeLock = React.lazy(() => import("./FridgeWakeLock"));
function FridgeWakeLockBoundary() {
  return (
    <LazyChunkBoundary fallback={null}>
      <React.Suspense fallback={null}>
        <LazyFridgeWakeLock />
      </React.Suspense>
    </LazyChunkBoundary>
  );
}

function DeferredTodayLayoutEditor({
  available,
}: {
  available: TodaySection[];
}) {
  const { saving, syncState } = useDisplayPreferences();
  const text = usePersonalLayoutShellText();
  const [started, setStarted] = React.useState(false);
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <button
        type="button"
        className={`${todayMenuItemClass} disabled:opacity-50`}
        disabled={saving || syncState !== "ready"}
        onClick={() => {
          setStarted(true);
          setOpen(true);
        }}
      >
        <SlidersHorizontal size={18} aria-hidden="true" />
        {text("customize")}
      </button>
      {started &&
        createPortal(
          <React.Suspense
            fallback={
              <p role="status" className="text-footnote text-label-secondary">
                {text("customize")}…
              </p>
            }
          >
            <LazyTodayLayoutEditor
              available={available}
              open={open}
              onOpenChange={setOpen}
              hideInternalLauncher
              showStatus={false}
            />
          </React.Suspense>,
          document.body,
        )}
    </>
  );
}

/**
 * Clock, relative "Updated" time and idle tick. Change polling and the slow
 * full refresh (#271) live in src/lib/board-sync.ts; there is no server job.
 */
const CLOCK_TICK_MS = 15 * 1000;

/**
 * Board grid (#262). Phones stack; portrait tablets lead with a full-width
 * schedule above paired supporting regions. `lg` is the desktop/app
 * layout; `lg:landscape` in fridge mode is the 16:10 touch hub (1280x800 and
 * 1920x1200): four columns that fit the screen, each region scrolling inside
 * itself. `usesoon` rows exist only when the #263 slot is filled.
 */
const GRID_BASE = "grid gap-3 md:gap-4 2xl:gap-6";
const GRID_APP = [
  'md:grid-cols-2 md:[grid-template-areas:"today_today"_"dinner_groceries"_"chores_chores"_"coming_coming"]',
  'lg:grid-cols-3 lg:[grid-template-areas:"today_dinner_groceries"_"chores_coming_coming"]',
].join(" ");
const GRID_APP_WITH_SLOT = [
  'md:grid-cols-2 md:[grid-template-areas:"today_today"_"dinner_groceries"_"chores_chores"_"usesoon_usesoon"_"coming_coming"]',
  'lg:grid-cols-3 lg:[grid-template-areas:"today_dinner_groceries"_"chores_coming_coming"_"usesoon_usesoon_usesoon"]',
].join(" ");
const GRID_APP_WITHOUT_CHORES = [
  'md:grid-cols-2 md:[grid-template-areas:"today_today"_"dinner_groceries"_"coming_coming"]',
  'lg:grid-cols-3 lg:[grid-template-areas:"today_dinner_groceries"_"coming_coming_coming"]',
].join(" ");
const GRID_APP_WITH_SLOT_WITHOUT_CHORES = [
  'md:grid-cols-2 md:[grid-template-areas:"today_today"_"dinner_groceries"_"usesoon_usesoon"_"coming_coming"]',
  'lg:grid-cols-3 lg:[grid-template-areas:"today_dinner_groceries"_"coming_coming_coming"_"usesoon_usesoon_usesoon"]',
].join(" ");
// Fridge hub (2026-11-19 fit fix): cards are sized to their content
// (`self-start` + `max-h-full`) instead of stretching to fixed row fractions,
// so Dinner no longer sits half empty while Groceries clips. Rows the card
// cannot fit are counted in an honest "+N more" (see FRIDGE_LIMITS); a card
// only scrolls inside itself as a last resort for very long text.
const GRID_FRIDGE =
  'lg:landscape:min-h-0 lg:landscape:flex-1 lg:landscape:grid-cols-[5fr_4fr_4fr_4fr] 2xl:landscape:grid-cols-[6fr_5fr_5fr_4fr] lg:landscape:grid-rows-[auto_minmax(0,1fr)] lg:landscape:[grid-template-areas:"today_dinner_chores_coming"_"today_groceries_chores_coming"] lg:landscape:[&>*]:min-h-0 lg:landscape:[&>*]:max-h-full lg:landscape:[&>*]:self-start lg:landscape:[&>*:not([data-testid=region-groceries]):not([data-testid=board-slot-use-soon])]:overflow-y-auto';
const GRID_FRIDGE_WITH_SLOT =
  'lg:landscape:min-h-0 lg:landscape:flex-1 lg:landscape:grid-cols-[5fr_4fr_4fr_4fr] 2xl:landscape:grid-cols-[6fr_5fr_5fr_4fr] lg:landscape:grid-rows-[auto_minmax(0,1fr)_auto] lg:landscape:[grid-template-areas:"today_dinner_chores_coming"_"today_groceries_chores_coming"_"today_groceries_usesoon_coming"] lg:landscape:[&>*]:min-h-0 lg:landscape:[&>*]:max-h-full lg:landscape:[&>*]:self-start lg:landscape:[&>*:not([data-testid=region-groceries]):not([data-testid=board-slot-use-soon])]:overflow-y-auto';
// Portrait fridge tablet (800x1280 and up): two columns that fit one screen,
// so "Use soon" and "Coming up" show without scrolling. `lg:portrait:` repeats
// the `md:portrait:` rules so they also beat the `lg:` app grid on a wide
// portrait tablet.
const GRID_FRIDGE_PORTRAIT =
  'md:portrait:min-h-0 md:portrait:flex-1 md:portrait:grid-cols-2 md:portrait:grid-rows-[minmax(0,1fr)_auto_auto] md:portrait:[grid-template-areas:"today_chores"_"dinner_groceries"_"coming_coming"] md:portrait:[&>*]:min-h-0 md:portrait:[&>*]:max-h-full md:portrait:[&>*]:self-start md:portrait:[&>*:not([data-testid=region-groceries]):not([data-testid=board-slot-use-soon])]:overflow-y-auto lg:portrait:grid-cols-2 lg:portrait:grid-rows-[minmax(0,1fr)_auto_auto] lg:portrait:[grid-template-areas:"today_chores"_"dinner_groceries"_"coming_coming"]';
const GRID_FRIDGE_PORTRAIT_WITH_SLOT =
  'md:portrait:min-h-0 md:portrait:flex-1 md:portrait:grid-cols-2 md:portrait:grid-rows-[minmax(0,1fr)_auto_auto_auto] md:portrait:[grid-template-areas:"today_chores"_"dinner_groceries"_"usesoon_groceries"_"coming_coming"] md:portrait:[&>*]:min-h-0 md:portrait:[&>*]:max-h-full md:portrait:[&>*]:self-start md:portrait:[&>*:not([data-testid=region-groceries]):not([data-testid=board-slot-use-soon])]:overflow-y-auto lg:portrait:grid-cols-2 lg:portrait:grid-rows-[minmax(0,1fr)_auto_auto_auto] lg:portrait:[grid-template-areas:"today_chores"_"dinner_groceries"_"usesoon_groceries"_"coming_coming"]';

/**
 * Fridge rows per card (2026-11-19). The fridge board fits one screen, so a
 * card shows what fits and says exactly how many more there are; it never
 * hides rows silently. `null` fit (a phone-sized fridge view) keeps the
 * stacked defaults except Groceries.
 */
export type FridgeFit = "landscape" | "portrait" | null;
export interface FridgeLimits {
  today?: number | ((crowded: boolean) => number);
  groceries: number;
  /** `crowded`: the "Use soon" tile takes a row of the same screen. */
  choreRows?: (people: number, crowded: boolean) => number;
  perDay?: number;
  useSoon?: number;
}
export const FRIDGE_LIMITS: Record<"landscape" | "portrait" | "stacked", FridgeLimits> = {
  landscape: {
    today: 6,
    groceries: 4,
    // Chores share their column with "Use soon" when it is there.
    choreRows: (people, crowded) =>
      Math.max(people, crowded ? 5 - people : 10 - 2 * people),
    perDay: 3,
    useSoon: 3,
  },
  portrait: {
    today: (crowded) => (crowded ? 2 : 3),
    groceries: 4,
    choreRows: (people, crowded) =>
      Math.max(people, (crowded ? 4 : 5) - people),
    perDay: 2,
    useSoon: 3,
  },
  stacked: { groceries: 4 },
};

const LANDSCAPE_FIT_QUERY = "(min-width: 1024px) and (orientation: landscape)";
const PORTRAIT_FIT_QUERY = "(min-width: 768px) and (orientation: portrait)";

/** Which fridge layout the CSS grid is using right now (matches its media queries). */
export function useFridgeFit(enabled: boolean): FridgeFit {
  // Null on the server and while hydrating (and when off), then the layout
  // the media queries pick, kept current as they change.
  return React.useSyncExternalStore(
    enabled ? subscribeFridgeFit : noopSubscribe,
    () => (enabled ? readFridgeFit() : null),
    () => null,
  );
}

const noopSubscribe = () => () => {};

function readFridgeFit(): FridgeFit {
  if (typeof window.matchMedia !== "function") return null;
  return window.matchMedia(LANDSCAPE_FIT_QUERY).matches
    ? "landscape"
    : window.matchMedia(PORTRAIT_FIT_QUERY).matches
      ? "portrait"
      : null;
}

function subscribeFridgeFit(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const landscape = window.matchMedia(LANDSCAPE_FIT_QUERY);
  const portrait = window.matchMedia(PORTRAIT_FIT_QUERY);
  landscape.addEventListener?.("change", onChange);
  portrait.addEventListener?.("change", onChange);
  return () => {
    landscape.removeEventListener?.("change", onChange);
    portrait.removeEventListener?.("change", onChange);
  };
}

/**
 * In the fridge hub the slot is a grid cell of fixed height; its tile fills it
 * and scrolls inside itself like the other regions, instead of overflowing.
 */
const USE_SOON_SLOT_FIT =
  "lg:landscape:min-h-0 lg:landscape:flex lg:landscape:flex-col lg:landscape:overflow-hidden lg:landscape:[&>section]:min-h-0 lg:landscape:[&>section]:flex-1 lg:landscape:[&>section]:overflow-y-auto";

export function boardGridClass(
  fridgeMode: boolean,
  hasUseSoon: boolean,
  hasChores = true,
): string {
  return [
    GRID_BASE,
    fridgeMode || hasChores
      ? hasUseSoon
        ? GRID_APP_WITH_SLOT
        : GRID_APP
      : hasUseSoon
        ? GRID_APP_WITH_SLOT_WITHOUT_CHORES
        : GRID_APP_WITHOUT_CHORES,
    fridgeMode && (hasUseSoon ? GRID_FRIDGE_WITH_SLOT : GRID_FRIDGE),
    fridgeMode &&
      (hasUseSoon ? GRID_FRIDGE_PORTRAIT_WITH_SLOT : GRID_FRIDGE_PORTRAIT),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Fridge "by person" layout (board setting `display.view`): the people
 * timeline fills the screen beside a narrow rail with tonight's dinner and the
 * grocery list. Portrait tablets put the rail underneath, side by side.
 */
const PEOPLE_GRID =
  "grid gap-3 md:gap-4 2xl:gap-6 [&>*]:min-w-0 lg:landscape:min-h-0 lg:landscape:flex-1 lg:landscape:grid-cols-[minmax(0,1fr)_minmax(14rem,17rem)] 2xl:landscape:grid-cols-[minmax(0,1fr)_minmax(18rem,26rem)] md:portrait:min-h-0 md:portrait:flex-1 md:portrait:grid-rows-[minmax(0,1fr)_auto]";
/** Grocery rows beside dinner on a portrait tablet; the rest is an honest "+N more". */
const PORTRAIT_RAIL_GROCERIES = 3;
const PEOPLE_RAIL =
  "flex flex-col gap-3 md:gap-4 2xl:gap-6 lg:landscape:min-h-0 lg:landscape:overflow-y-auto md:portrait:flex-row md:portrait:items-start [&>*]:min-w-0 md:portrait:[&>*]:flex-1";

/**
 * Hides the app chrome for a mounted tablet. Rendered only in fridge mode, so
 * leaving the mode (a normal navigation) removes it. The nav is removed from
 * the accessibility tree and focus order too, not just covered.
 */
const FRIDGE_CHROME_CSS = `
[data-dashboard-navigation], .tab-bar { display: none !important; }
[data-offline-banner] { display: none !important; }
#main-content { padding-top: 0 !important; padding-bottom: 0 !important; }
#main-content > div { max-width: none !important; padding: 0 !important; }
`;

/** Person boards ask the signed-in version route (#271). */
async function fetchPersonBoardVersion(
  memberProtocol?: TodayBoardData["memberProtocol"],
): Promise<string> {
  const res = await fetch("/api/family/board-version", {
    cache: "no-store",
    credentials: "same-origin",
    headers: memberProtocol === 2 ? { "X-Member-Protocol": "2" } : undefined,
  });
  if (!res.ok) throw new Error(`board version ${res.status}`);
  const body = (await res.json()) as { version?: unknown };
  if (typeof body.version !== "string")
    throw new Error("board version missing");
  return body.version;
}

function BoardSkeleton() {
  const text = useTodayBoardText();
  return (
    <div aria-busy="true" className="space-y-5">
      <p className="sr-only" role="status">
        {text("todayBoardLoading")}
      </p>
      <div className="h-14 w-72 max-w-full rounded-[var(--radius-md)] bg-[var(--surface-fill)]" />
      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-64 rounded-[var(--radius-xl)] bg-[var(--surface-fill)]"
          />
        ))}
      </div>
    </div>
  );
}

type LazyChunkBoundaryProps = {
  children: React.ReactNode;
  fallback: React.ReactNode;
};

type LazyChunkBoundaryState = { failed: boolean };

/** Turns a failed optional chunk into a local retry instead of taking down the board. */
export class LazyChunkBoundary extends React.Component<
  LazyChunkBoundaryProps,
  LazyChunkBoundaryState
> {
  state: LazyChunkBoundaryState = { failed: false };

  static getDerivedStateFromError(): LazyChunkBoundaryState {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The optional inventory tile keeps its reserved slot while its chunk loads. */
export function UseSoonRegionFallback({
  status,
  onRetry,
}: {
  status: "loading" | "error";
  onRetry?: () => void;
}) {
  const text = useTodayBoardText();
  return (
    <section
      aria-busy={status === "loading" ? "true" : undefined}
      aria-label={
        status === "loading"
          ? text("lazyUseSoonLoading")
          : text("lazyUseSoonError")
      }
      data-testid="use-soon-fallback"
      className={regionClass}
    >
      <p
        role={status === "error" ? "alert" : "status"}
        className="text-[16px] leading-relaxed text-label-secondary"
      >
        {status === "loading"
          ? text("lazyUseSoonLoading")
          : text("lazyUseSoonError")}
      </p>
      {status === "error" && onRetry && (
        <button
          type="button"
          className="btn-secondary mt-4 min-h-11 min-w-[44px]"
          onClick={onRetry}
        >
          {text("retry")}
        </button>
      )}
      {status === "loading" && (
        <div aria-hidden="true" className="mt-4 space-y-3">
          <div className="h-7 w-32 rounded-[var(--radius-md)] bg-[var(--surface-fill)]" />
          <div className="h-12 rounded-[var(--radius-md)] bg-[var(--surface-fill)]" />
        </div>
      )}
    </section>
  );
}

function UseSoonRegionLoaded({
  onLoaded,
  children,
}: {
  onLoaded: () => void;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    onLoaded();
  }, [onLoaded]);
  return children;
}

function LazyUseSoon({
  items,
  inventoryHref,
  onLoaded,
  maxRows,
}: {
  items: UseSoonEntry[];
  inventoryHref: string | null;
  onLoaded: () => void;
  maxRows?: number;
}) {
  const [attempt, setAttempt] = React.useState(0);
  const [UseSoonRegion, setUseSoonRegion] = React.useState(createUseSoonRegion);
  const restoreFocus = React.useRef(false);
  const loaded = React.useCallback(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    onLoaded();
  }, [onLoaded]);
  const retry = React.useCallback(() => {
    restoreFocus.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.tagName.toLowerCase() === "button";
    setUseSoonRegion(createUseSoonRegion());
    setAttempt((value) => value + 1);
  }, []);

  return (
    <LazyChunkBoundary
      key={attempt}
      fallback={<UseSoonRegionFallback status="error" onRetry={retry} />}
    >
      <React.Suspense fallback={<UseSoonRegionFallback status="loading" />}>
        <UseSoonRegionLoaded onLoaded={loaded}>
          <UseSoonRegion
            items={items}
            inventoryHref={inventoryHref}
            {...(maxRows === undefined ? {} : { maxRows })}
          />
        </UseSoonRegionLoaded>
      </React.Suspense>
    </LazyChunkBoundary>
  );
}

type AmbientCoverFallbackProps = {
  state: AmbientState;
  status: "loading" | "error";
  onWake: () => void;
  onRetry?: () => void;
};

/** The cover remains an accessible, inert-board surface while its optional chunk loads. */
export function AmbientCoverFallback({
  state,
  status,
  onWake,
  onRetry,
}: AmbientCoverFallbackProps) {
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const retryButtonRef = React.useRef<HTMLButtonElement>(null);
  const text = useTodayBoardText();

  React.useEffect(() => {
    const focusTarget =
      status === "error" ? retryButtonRef.current : buttonRef.current;
    focusTarget?.focus({ preventScroll: true });
  }, [status]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={state.ambient ? text("calmDisplay") : text("nightDimming")}
      aria-busy={status === "loading" ? "true" : undefined}
      data-testid="ambient-cover"
      data-ambient={state.ambient ? "true" : "false"}
      data-dim={state.dim ? "true" : "false"}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onWake();
      }}
      className="fixed inset-0 z-[80] flex cursor-pointer select-none items-end justify-end bg-[#0d1117]/95 p-8 text-white"
    >
      <div
        data-ambient-cover-controls="true"
        className="relative z-10 flex flex-col items-end gap-3 text-right"
      >
        <p role={status === "error" ? "alert" : "status"}>
          {status === "loading"
            ? text("lazyAmbientLoading")
            : text("lazyAmbientError")}
        </p>
        {status === "error" && onRetry && (
          <button
            ref={retryButtonRef}
            type="button"
            className="btn-secondary min-h-11 min-w-[44px] bg-white/15 text-white border-white/50 hover:bg-white/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRetry();
            }}
          >
            {text("retry")}
          </button>
        )}
        <button
          ref={buttonRef}
          type="button"
          className="btn-primary min-h-11 min-w-[44px]"
        >
          {text("showBoard")}
        </button>
      </div>
    </div>
  );
}

function WeatherTileFallback({
  status,
  onRetry,
}: {
  status: "loading" | "error";
  onRetry?: () => void;
}) {
  const text = useTodayBoardText();
  return (
    <section
      aria-busy={status === "loading" ? "true" : undefined}
      aria-label={text("weather")}
      className="flex min-h-11 min-w-0 items-center gap-3 rounded-[var(--radius-lg)] border border-[var(--surface-separator)] bg-[var(--surface-elevated)] px-3 py-2"
    >
      <p role={status === "error" ? "alert" : "status"}>
        {status === "loading"
          ? text("lazyWeatherLoading")
          : text("lazyWeatherError")}
      </p>
      {status === "error" && onRetry && (
        <button
          type="button"
          className="btn-secondary min-h-11 min-w-[44px]"
          onClick={onRetry}
        >
          {text("retry")}
        </button>
      )}
    </section>
  );
}

function WeatherTileLoaded({
  onLoaded,
  children,
}: {
  onLoaded: () => void;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    onLoaded();
  }, [onLoaded]);
  return children;
}

function createWeatherTile() {
  return React.lazy(async () => {
    const weatherTileModule = await import("./weather-tile");
    return { default: weatherTileModule.WeatherTile };
  });
}

function LazyWeatherTile({ view }: { view: WeatherView }) {
  const [attempt, setAttempt] = React.useState(0);
  const [WeatherTile, setWeatherTile] = React.useState(createWeatherTile);
  const restoreFocus = React.useRef(false);
  const weatherRegionRef = React.useRef<HTMLDivElement>(null);
  const onLoaded = React.useCallback(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    weatherRegionRef.current?.focus({ preventScroll: true });
  }, []);
  const retry = React.useCallback(() => {
    restoreFocus.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.tagName.toLowerCase() === "button";
    setWeatherTile(createWeatherTile());
    setAttempt((value) => value + 1);
  }, []);

  return (
    <div ref={weatherRegionRef} tabIndex={-1} className="min-w-0">
      <LazyChunkBoundary
        key={attempt}
        fallback={<WeatherTileFallback status="error" onRetry={retry} />}
      >
        <React.Suspense fallback={<WeatherTileFallback status="loading" />}>
          <WeatherTileLoaded onLoaded={onLoaded}>
            <WeatherTile view={view} />
          </WeatherTileLoaded>
        </React.Suspense>
      </LazyChunkBoundary>
    </div>
  );
}

function createAmbientCover() {
  return React.lazy(() => import("./ambient-cover"));
}

function LazyAmbientCover(props: {
  state: AmbientState;
  now: Date;
  weather: WeatherView | null;
  next: NextEventView | null;
  dinner: string | null;
  photos: BoardPhoto[];
  onWake: () => void;
}) {
  const [attempt, setAttempt] = React.useState(0);
  const [AmbientCover, setAmbientCover] = React.useState(createAmbientCover);
  const retry = React.useCallback(() => {
    setAmbientCover(createAmbientCover());
    setAttempt((value) => value + 1);
  }, []);

  return (
    <LazyChunkBoundary
      key={attempt}
      fallback={
        <AmbientCoverFallback
          state={props.state}
          status="error"
          onWake={props.onWake}
          onRetry={retry}
        />
      }
    >
      <React.Suspense
        fallback={
          <AmbientCoverFallback
            state={props.state}
            status="loading"
            onWake={props.onWake}
          />
        }
      >
        <AmbientCover {...props} />
      </React.Suspense>
    </LazyChunkBoundary>
  );
}

export default function TodayBoard({
  data,
  cachedSnapshot = false,
  fridgeMode,
  onRefresh,
  checkVersion,
  actions,
  banner,
  useSoon,
  viewer,
  tileActions,
  groceryAction,
  choresShownElsewhere,
  preparationBacklinks = {},
  onCoveredChange,
  starts,
}: {
  onCoveredChange?: (covered: boolean) => void;
  /**
   * Household facts for honest empty cards on the personal page (never sent
   * to the fridge or the paired tablet): has a chore ever been added, is
   * there a grocery list. Omitted: the plain empty copy.
   */
  starts?: TodayStarts;
  preparationBacklinks?: import("@/lib/event-preparation/discovery").PreparationBacklinks;
  data: TodayBoardData;
  /** Exact chore IDs rendered by the personal home summary. Ignored in fridge mode. */
  choresShownElsewhere?: readonly string[];
  /** Persisted device snapshot: display its server generation age, not mount time. */
  cachedSnapshot?: boolean;
  fridgeMode: boolean;
  /**
   * The signed-in person (#274): their chores (any chore for a parent) and
   * the groceries become tappable, with Undo. Omitted: the board is read-only.
   */
  viewer?: { id: string; role: string } | null;
  /** Replaces the person actions (the paired tablet's §9.2 writes, #274). */
  tileActions?: BoardActions;
  /** Device grocery capture control; omitted on person and read-only boards. */
  groceryAction?: React.ReactNode;
  /**
   * Shared tablet (/device/today, #241): re-fetch the device DTO instead of
   * re-requesting a person server component.
   */
  onRefresh?: () => void;
  /**
   * Resolves the server's current board version (#271). Defaults to the
   * signed-in route; the shared tablet passes GET /api/device/today/version.
   */
  checkVersion?: () => Promise<string>;
  /** Replaces the fridge-mode toggle in the header (the tablet has no person pages to return to). */
  actions?: React.ReactNode;
  /** Shown above the header, inside the board (the tablet's parent-mode banner). */
  banner?: React.ReactNode;
  /**
   * Overrides the "Use soon" slot (`usesoon` grid area: under Groceries in the
   * fridge landscape hub, a full-width row elsewhere). By default the board
   * fills it from `data.useSoon` (#263) with UseSoonRegion, and leaves it out
   * entirely when there is nothing to use soon or inventory is off.
   */
  useSoon?: React.ReactNode;
}) {
  // "Today" is the viewer's local day, which the server cannot know, so the
  // board renders after mount (a brief skeleton) instead of risking a
  // hydration mismatch or a wrong-day render on a server in another zone.
  const { today: personalLayout } = useDisplayPreferences();
  const nowMs = useNow(CLOCK_TICK_MS);
  const now = React.useMemo(
    () => (nowMs === null ? null : new Date(nowMs)),
    [nowMs],
  );
  // Date and time labels follow the viewer's locale (display only).
  const displayLocale = useDisplayLocale();
  const text = useTodayBoardText();
  const router = useRouter();
  // Visible sync (#271): version polling, re-fetch on change, words for
  // "Updated …", offline and stale. Times are on the viewer's own clock.
  const refresh = React.useCallback(
    () => (onRefresh ? onRefresh() : router.refresh()),
    [onRefresh, router],
  );
  const { lastSyncAt, online, failing, announcement } = useBoardSync({
    version: data.version,
    generatedAt: data.generatedAt,
    checkVersion:
      checkVersion ?? (() => fetchPersonBoardVersion(data.memberProtocol)),
    refresh,
    announcementMessage: text("boardUpdated"),
  });
  const snapshotTime = Date.parse(data.generatedAt);
  const shownSyncAt = cachedSnapshot
    ? Number.isFinite(snapshotTime)
      ? snapshotTime
      : null
    : lastSyncAt;
  // Tiles act directly (#274): optimistic chore/grocery state, Undo toasts, rollback.
  const personActions = usePersonBoardActions(
    tileActions ? null : viewer,
    refresh,
  );
  const tiles = useBoardTiles(
    data.chores,
    data.shopping,
    tileActions ?? personActions,
  );

  // Calm display and night hours (#271): fridge mode only.
  const display: BoardDisplayData = data.display ?? DEFAULT_BOARD_DISPLAY;
  const {
    state: ambient,
    covered,
    wake,
  } = useIdleCover({
    enabled: fridgeMode,
    now: now ? now.getTime() : null,
    display,
  });
  React.useEffect(() => {
    onCoveredChange?.(covered);
  }, [covered, onCoveredChange]);
  const boardRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    // Covered: the board leaves the focus order and the accessibility tree
    // (React 18 has no `inert` prop).
    boardRef.current?.toggleAttribute("inert", covered);
  }, [covered]);

  const view = React.useMemo(() => {
    if (!now) return null;
    const today = localDayKey(now);
    // Member colours (#262), resolved once so every region agrees.
    const colors = memberColors(data.members);
    const names = memberDisplayNames(data.members);
    const withColors = data.members.map((m) => ({
      ...m,
      color: colors.get(m.id),
    }));
    const people = new Map<string, BoardPerson>(
      data.members.map((m) => [
        m.id,
        { name: names.get(m.id) ?? m.name, color: colors.get(m.id)! },
      ]),
    );
    return {
      day: today,
      today: eventsLeftToday(data.events, now),
      dinner: dinnerOn(data.dinners, today),
      chores: choresDueTodayByPerson(
        !fridgeMode && choresShownElsewhere?.length
          ? tiles.chores.filter(
              (chore) => !choresShownElsewhere.includes(chore.id),
            )
          : tiles.chores,
        withColors,
        now,
      ),
      comingUp: comingUp(
        data.events,
        data.dinners,
        now,
        COMING_UP_DAYS,
        displayLocale,
      ),
      people,
      members: withColors,
      names,
      weather: weatherView(data.weather, now),
      useSoon: itemsToUseSoon(data.useSoon, now),
      next: nextEvent(data.events, now, displayLocale),
    };
  }, [
    data,
    now,
    tiles.chores,
    displayLocale,
    fridgeMode,
    choresShownElsewhere,
  ]);

  const showChores =
    fridgeMode || !choresShownElsewhere?.length || Boolean(view?.chores.length);
  const fridgeFit = useFridgeFit(fridgeMode);
  const limits: FridgeLimits | null = fridgeMode
    ? FRIDGE_LIMITS[fridgeFit ?? "stacked"]
    : null;
  const useSoonSlotRef = React.useRef<HTMLDivElement>(null);
  const onUseSoonLoaded = React.useCallback(() => {
    useSoonSlotRef.current
      ?.querySelector<HTMLElement>('[data-testid="region-usesoon"]')
      ?.focus({ preventScroll: true });
  }, []);

  // "Use soon" tile (#263): only when there is something to use (null otherwise).
  const useSoonSlot =
    useSoon ??
    (view && view.useSoon.length > 0 ? (
      <LazyUseSoon
        items={view.useSoon}
        inventoryHref={data.links.inventory ?? null}
        onLoaded={onUseSoonLoaded}
        maxRows={limits?.useSoon}
      />
    ) : null);

  // A legacy reader must never show an account-only partial board when a
  // profile subject is present. The server marker is deliberately rendered as
  // a local, translated recovery surface; its opaque code never reaches UI.
  if (data.protocolError) {
    return (
      <main
        data-testid="today-board-compatibility"
        data-mode={fridgeMode ? "fridge" : "app"}
        className="flex min-h-screen items-center justify-center bg-[var(--surface-grouped)] px-4 py-10 sm:px-6 lg:px-8"
      >
        {fridgeMode && <FridgeWakeLockBoundary />}
        <section
          role="alert"
          aria-labelledby="today-board-compatibility-title"
          className="w-full max-w-2xl rounded-[var(--radius-xl)] border border-[var(--surface-separator)] bg-[var(--surface-elevated)] p-6 shadow-sm sm:p-8"
        >
          <h1
            id="today-board-compatibility-title"
            className="font-display text-[30px] font-semibold leading-tight text-label-primary"
          >
            {text("protocolCompatibilityTitle")}
          </h1>
          <p className="mt-3 max-w-xl text-[17px] leading-7 text-label-secondary">
            {text("protocolCompatibilityBody")}
          </p>
          <button
            type="button"
            onClick={refresh}
            className="btn-primary mt-6 min-h-11 min-w-[44px]"
          >
            {text("refreshBoard")}
          </button>
        </section>
      </main>
    );
  }

  const personal = Boolean(viewer && !tileActions && !fridgeMode);
  // A household with no grocery list at all (older households; new ones get
  // "Groceries" at creation). The tablet knows from its own list read.
  const noGroceryList = data.groceryLists
    ? data.groceryLists.length === 0
    : starts
      ? !starts.hasGroceryList
      : false;
  const isParentViewer = viewer?.role === "parent";
  const addEventHref =
    data.links.calendar &&
    viewer &&
    canRoleAccessPath(viewer.role, "/dashboard/calendar/create")
      ? "/dashboard/calendar/create"
      : null;
  const addChoreHref =
    data.links.chores && isParentViewer ? "/dashboard/chores/create" : null;
  const groceriesHref =
    data.links.lists === "/dashboard/lists"
      ? "/dashboard/lists/groceries"
      : data.links.lists;
  const availableSections: TodaySection[] = ["next", "coming"];
  if (data.dinners !== null) availableSections.push("dinner");
  if (data.links.lists && tiles.shopping) availableSections.push("groceries");
  if (useSoonSlot) availableSections.push("usesoon");
  const calendarHref = data.links.calendar
    ? `${data.links.calendar}${data.links.calendar.includes("?") ? "&" : "?"}view=${personalLayout.calendarView}`
    : null;
  const renderPersonalSection = (section: TodaySection) => {
    if (!view) return null;
    switch (section) {
      case "next":
        return (
          <NextUpRegion
            preparationEnabled={
              personal &&
              !cachedSnapshot &&
              viewer?.role === "parent" &&
              Boolean(data.links.calendar && data.links.chores)
            }
            preparationBacklinks={preparationBacklinks}
            compactEmpty
            calm
            addEventHref={addEventHref}
            addChoreHref={addChoreHref}
            noChoresYet={starts ? !starts.hasChore : false}
            events={view.today}
            people={view.people}
            chores={view.chores}
            showChores={showChores && personalLayout.includeChores}
            calendarHref={calendarHref}
            choresHref={data.links.chores}
            onTick={tiles.tickChore}
            canTick={tiles.canTickChore}
          />
        );
      case "dinner":
        if (data.dinners !== null && !view.dinner)
          return (
            <EmptyRegionLine
              id="board-dinner"
              area="dinner"
              title={text("dinnerTonight")}
              icon={UtensilsCrossed}
              glyph="meals"
              message={text("dinnerEmpty")}
              action={
                data.links.meals ? (
                  <Link
                    href={mealDayHref(data.links.meals, view.day)!}
                    className={emptyLineActionClass}
                  >
                    {text("planDinner")}
                  </Link>
                ) : undefined
              }
            />
          );
        // Calm Today: tonight's dinner is one line that opens the meal day.
        if (!view.dinner) return null;
        return (
          <RegionLine
            id="board-dinner"
            area="dinner"
            title={text("dinnerTonight")}
            icon={UtensilsCrossed}
            glyph="meals"
            href={mealDayHref(data.links.meals, view.day)}
            hrefLabel={text("openMeals")}
            value={
              view.dinner.recipeName ??
              view.dinner.recipeTitle ??
              text("dinnerPlanned")
            }
            valueTestId="dinner-tonight"
          />
        );
      case "groceries":
        if (tiles.shopping && tiles.shopping.total === 0)
          return (
            <EmptyRegionLine
              id="board-groceries"
              area="groceries"
              title={text("groceries")}
              icon={ShoppingCart}
              glyph="lists"
              message={text(
                noGroceryList ? "groceryNoList" : "groceryNothingToBuy",
              )}
              action={
                noGroceryList ? (
                  canCreateList(viewer?.role) ? (
                    <LazyChunkBoundary fallback={null}>
                      <React.Suspense fallback={null}>
                        <LazyCreateGroceryListButton
                          onCreated={refresh}
                          className={emptyLineActionClass}
                        />
                      </React.Suspense>
                    </LazyChunkBoundary>
                  ) : undefined
                ) : groceriesHref ? (
                  <Link href={groceriesHref} className={emptyLineActionClass}>
                    {text("addGroceries")}
                  </Link>
                ) : undefined
              }
            />
          );
        // Calm Today: a count that opens the list. Ticking items off stays
        // on the list itself, not on the home line.
        if (!tiles.shopping) return null;
        return (
          <RegionLine
            id="board-groceries"
            area="groceries"
            title={text("groceries")}
            icon={ShoppingCart}
            glyph="lists"
            href={groceriesHref}
            hrefLabel={text("openGroceryLists")}
            value={text("toBuy", { count: tiles.shopping.total })}
          />
        );
      case "coming": {
        const next = comingUpSummary(view.comingUp, data.dinners !== null);
        if (!next)
          return (
            <EmptyRegionLine
              id="board-coming"
              area="coming"
              title={text("comingUp")}
              icon={CalendarRange}
              glyph="family"
              message={text("comingEmptyAll")}
              action={
                isParentViewer && data.links.calendar ? (
                  <Link
                    href="/dashboard/settings#calendar-subscriptions"
                    className={emptyLineActionClass}
                  >
                    {text("connectCalendar")}
                  </Link>
                ) : undefined
              }
            />
          );
        // Calm Today: the next thing in the coming days, and how many more.
        const day = next.tomorrow ? text("tomorrow") : next.day.label;
        const title =
          next.kind === "dinner"
            ? text("dinnerLabel", { name: next.title ?? text("planned") })
            : (next.title ?? "");
        return (
          <RegionLine
            id="board-coming"
            area="coming"
            title={text("comingUp")}
            icon={CalendarRange}
            glyph="family"
            href={
              next.kind === "dinner"
                ? mealDayHref(data.links.meals, next.day.dayKey)
                : calendarHref
            }
            hrefLabel={text(
              next.kind === "dinner" ? "openMeals" : "openCalendar",
            )}
            value={text("comingLine", { title, day })}
            more={
              next.more > 0 ? text("plusMore", { count: next.more }) : null
            }
          />
        );
      }
      case "usesoon":
        return (
          <div ref={useSoonSlotRef} data-testid="board-slot-use-soon">
            {useSoonSlot}
          </div>
        );
    }
  };

  return (
    <>
      {fridgeMode && <FridgeWakeLockBoundary />}
      <div
        ref={boardRef}
        data-testid="today-board"
        data-mode={fridgeMode ? "fridge" : "app"}
        className={
          fridgeMode
            ? // On a landscape fridge tablet the board fits the viewport: the grid
              // takes the height left under the header and each region scrolls
              // inside itself instead of pushing content below the fold.
              // A portrait tablet fits the screen the same way (2026-11-19).
              "min-h-screen bg-[var(--surface-grouped)] px-4 py-5 sm:px-6 lg:px-8 lg:py-6 2xl:px-10 2xl:py-8 lg:landscape:flex lg:landscape:h-dvh lg:landscape:min-h-0 lg:landscape:flex-col lg:landscape:overflow-hidden md:portrait:flex md:portrait:h-dvh md:portrait:min-h-0 md:portrait:flex-col md:portrait:overflow-hidden"
            : personal
              ? "bg-[var(--surface-grouped)]"
              : "bg-[var(--surface-grouped)] [&_[data-testid=region-dinner]]:bg-accent-tint [&_[data-testid=region-dinner]]:border-transparent"
        }
      >
        {fridgeMode && <style>{FRIDGE_CHROME_CSS}</style>}
        {banner}

        <header className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 md:mb-5 2xl:mb-8">
          <div className="min-w-0">
            <p
              className={`${personal ? "hidden sm:block" : ""} mb-1 text-[13px] font-semibold uppercase tracking-[0.12em] text-label-secondary md:text-[14px] 2xl:text-[20px]`}
            >
              {text("today")}
            </p>
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
              <h1
                data-testid="board-date"
                className={`font-display ${personal ? "text-[24px] sm:text-[30px]" : "text-[30px]"} font-semibold tracking-tight leading-tight text-label-primary md:text-[40px] lg:text-[44px] 2xl:text-[56px]`}
              >
                {now ? formatLongDate(now, displayLocale) : text("today")}
              </h1>
              {now && (
                <p
                  data-testid="board-clock"
                  className={`${personal ? "hidden sm:block" : ""} text-[20px] font-medium tabular-nums text-label-secondary md:text-[26px] lg:text-[32px] 2xl:text-[44px]`}
                >
                  <span className="sr-only">{text("time")}</span>
                  {formatTime(now, displayLocale)}
                </p>
              )}
            </div>
          </div>

          {/* Right cluster: weather (#262, only when the household opted in and a
            forecast is available) above the refresh time and the mode action. */}
          <div
            className={`${personal && !view?.weather ? "hidden sm:flex" : "flex"} w-full min-w-0 flex-col items-start gap-2 sm:w-auto sm:items-end`}
          >
            {view?.weather && (
              <div className="w-full min-w-0 sm:w-auto">
                <LazyWeatherTile view={view.weather} />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 sm:justify-end">
              {now && (
                <UpdatedLine
                  lastSyncAt={shownSyncAt}
                  now={now.getTime()}
                  className={`${personal ? "hidden sm:block" : ""} text-[13px] text-label-secondary md:text-[15px] 2xl:text-[19px]`}
                />
              )}
              {actions ? (
                actions
              ) : fridgeMode ? (
                <>
                  {/* A parent at the fridge can go straight to choosing the
                    calm-screen photos (parents only, like the settings page). */}
                  {isParentViewer && (
                    <Link
                      href="/dashboard/family/settings#household-board"
                      className={actionLinkClass}
                      data-testid="fridge-photos-link"
                    >
                      <Images className="h-5 w-5" aria-hidden="true" />
                      {text("familyPhotos")}
                    </Link>
                  )}
                  <Link href="/dashboard/today" className={actionLinkClass}>
                    <Minimize2 className="h-5 w-5" aria-hidden="true" />
                    {text("exitFridgeMode")}
                  </Link>
                </>
              ) : personal ? null : (
                <span className={personalStyles.fridgeEntry}>
                  <Link
                    href="/dashboard/today?mode=fridge"
                    className={actionLinkClass}
                  >
                    <Maximize2 className="h-5 w-5" aria-hidden="true" />
                    {text("fridgeMode")}
                  </Link>
                </span>
              )}
            </div>
          </div>
        </header>

        {!fridgeMode && viewer && !tileActions && (
          <>
            <DisplayPreferencesStatus />
            <TodayControls
              links={data.links}
              role={viewer.role}
              onRefresh={refresh}
              online={online}
            >
              <DeferredTodayLayoutEditor available={availableSections} />
              {/* Fridge mode stays reachable on large screens, but quiet. */}
              <span className={personalStyles.fridgeEntry}>
                <Link
                  href="/dashboard/today?mode=fridge"
                  className={todayMenuItemClass}
                >
                  <Maximize2 size={18} aria-hidden="true" />
                  {text("fridgeMode")}
                </Link>
              </span>
              {now && (
                <UpdatedLine
                  lastSyncAt={shownSyncAt}
                  now={now.getTime()}
                  testId="today-menu-updated"
                  className="px-3 py-2 text-footnote text-label-secondary sm:hidden"
                />
              )}
            </TodayControls>
          </>
        )}
        {viewer && !tileActions && (
          <PersonQueueStorageRecovery userId={viewer.id} />
        )}

        {now && (
          <SyncNotice
            lastSyncAt={shownSyncAt}
            now={now.getTime()}
            online={online}
            canGoStale={failing || cachedSnapshot}
            what="board"
            appBanner={!fridgeMode}
            className="mb-5"
          />
        )}
        <SyncAnnouncer message={announcement} testId="board-sync-announce" />

        {view && personal ? (
          <div
            data-testid="board-grid"
            data-personal-layout
            className={`${personalStyles.layout} ${personalLayout.density === "compact" ? personalStyles.compact : ""}`}
          >
            {personalLayout.order
              .filter(
                (section) =>
                  availableSections.includes(section) &&
                  !personalLayout.hidden.includes(section),
              )
              .map((section) => (
                <div key={section} data-today-section={section}>
                  {renderPersonalSection(section)}
                </div>
              ))}
          </div>
        ) : view && now && fridgeMode && display.view === "people" ? (
          <div data-testid="board-grid" data-board-view="people" className={PEOPLE_GRID}>
            <PeopleBoard
              events={data.events}
              members={view.members}
              names={view.names}
              chores={view.chores}
              now={now}
              dayKey={view.day}
              calendarHref={data.links.calendar}
              choresHref={data.links.chores}
              onTick={tiles.tickChore}
              canTick={tiles.canTickChore}
              defaultHours={fridgeFit === "portrait" ? PORTRAIT_TIMELINE_HOURS : undefined}
            />
            <div className={PEOPLE_RAIL}>
              <DinnerRegion
                day={view.day}
                dinner={view.dinner}
                compactLandscape
                mealsEnabled={data.dinners !== null}
                mealsHref={data.links.meals}
                featuresHref={data.links.features}
              />
              <GroceriesRegion
                compactLandscape
                noList={noGroceryList}
                shopping={tiles.shopping}
                listsHref={data.links.lists}
                onTick={tiles.tickGrocery}
                action={groceryAction}
                maxRows={fridgeFit === "portrait" ? PORTRAIT_RAIL_GROCERIES : limits?.groceries}
              />
            </div>
          </div>
        ) : view ? (
          <div
            data-testid="board-grid"
            className={boardGridClass(
              fridgeMode,
              Boolean(useSoonSlot),
              fridgeMode && showChores,
            )}
          >
            {fridgeMode ? (
              <ScheduleRegion
                events={view.today}
                calendarHref={data.links.calendar}
                people={view.people}
                {...(limits?.today === undefined
                  ? {}
                  : {
                      maxRows:
                        typeof limits.today === "function"
                          ? limits.today(Boolean(useSoonSlot))
                          : limits.today,
                    })}
              />
            ) : (
              <NextUpRegion
                preparationEnabled={
                  personal &&
                  !cachedSnapshot &&
                  viewer?.role === "parent" &&
                  Boolean(data.links.calendar && data.links.chores)
                }
                preparationBacklinks={preparationBacklinks}
                events={view.today}
                people={view.people}
                chores={view.chores}
                showChores={showChores}
                calendarHref={data.links.calendar}
                choresHref={data.links.chores}
                onTick={tiles.tickChore}
                canTick={tiles.canTickChore}
              />
            )}
            <DinnerRegion
              day={view.day}
              dinner={view.dinner}
              compactLandscape={fridgeMode}
              mealsEnabled={data.dinners !== null}
              mealsHref={data.links.meals}
              featuresHref={data.links.features}
            />
            {/* A personal summary may already contain all today's chore rows. */}
            {fridgeMode && showChores && (
              <ChoresRegion
                preparationContext={
                  cachedSnapshot ? undefined : data.sharedPreparationContext
                }
                people={view.chores}
                choresHref={data.links.chores}
                onTick={tiles.tickChore}
                canTick={tiles.canTickChore}
                rowBudget={limits?.choreRows?.(
                  view.chores.length,
                  Boolean(useSoonSlot),
                )}
              />
            )}
            <GroceriesRegion
              compactLandscape={fridgeMode}
              noList={noGroceryList}
              shopping={tiles.shopping}
              listsHref={data.links.lists}
              onTick={tiles.tickGrocery}
              action={groceryAction}
              maxRows={limits?.groceries}
            />
            <ComingUpRegion
              days={view.comingUp}
              mealsEnabled={data.dinners !== null}
              stackInLandscape={fridgeMode}
              {...(limits?.perDay === undefined ? {} : { maxPerDay: limits.perDay })}
            />
            {useSoonSlot && (
              <div
                ref={useSoonSlotRef}
                data-testid="board-slot-use-soon"
                className={`min-w-0 ${areaClass.usesoon} ${USE_SOON_SLOT_FIT}`}
              >
                {useSoonSlot}
              </div>
            )}
          </div>
        ) : (
          <BoardSkeleton />
        )}
      </div>
      {covered && now && (
        <LazyAmbientCover
          state={ambient}
          now={now}
          weather={view?.weather ?? null}
          next={view?.next ?? null}
          dinner={dinnerTitle(view?.dinner ?? null, text("dinnerPlanned"))}
          photos={display.photos ?? []}
          onWake={wake}
        />
      )}
    </>
  );
}
