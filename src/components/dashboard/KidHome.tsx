"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Star, Gift, Calendar, Sparkles, X, Hourglass } from "lucide-react";

import { BrandMotion } from "@/components/ui/brand-motion";
import { MOTION } from "@/lib/brand-illustrations";
import { Avatar } from "@/components/ui/avatar";
import { CheckboxRow } from "@/components/ui/checkbox-row";
import { ProgressRing } from "@/components/ui/progress-ring";
import { ListRow } from "@/components/ui/list-row";
import { cn } from "@/lib/utils";
import { xpForNextLevel } from "@/lib/gamification";
import { useDisplayPreferences } from "@/components/providers/display-preferences-provider";
import { useFeatureEnabled } from "@/components/providers/features-provider";
import type { UserRole } from "@/types";
import {
  useKeepClearOfUndoToast,
  useToast,
  useUndoToast,
} from "@/components/ui/toast";
import { setChoreDone } from "@/lib/chore-tick-client";
import {
  formatDateOnly,
  isDueToday,
  toDateOnlyLocal,
  toDateOnlyUTC,
} from "@/lib/dates";
import { allDayCovers } from "@/lib/all-day";
import {
  groupByRoutine,
  normalizeRoutineName,
  suggestRoutineIconForTitle,
} from "@/lib/routine-icons";
import { RoutineIcon } from "@/components/chores/RoutineIcon";
import { ReadAloudButton } from "@/components/ui/read-aloud-button";
import { canRoleAccessPath } from "@/lib/kid-access";
import KidRoutines from "./KidRoutines";
import { OwnPreparationNote } from "@/components/calendar/preparation/OwnPreparationNote";
import type { OwnPreparationContext } from "@/lib/event-preparation/discovery";
import { useLocalNow } from "@/components/ui/use-hydrated";
import { useDisplayLocale } from "@/components/ui/use-display-locale";
import { useRewardsText } from "@/i18n/rewards";
import {
  kidMarkDoneMessage,
  kidSyncRefusedMessage,
  useKidHomeText,
} from "@/i18n/kid-home";
import { useChoreCompletionSync } from "./use-chore-completion-sync";
import { IDEMPOTENCY_HEADER, newIdempotencyKey } from "@/lib/idempotency-key";
import Link from "next/link";
import ExplorePanel from "@/components/layout/ExplorePanel";
import { QuietDisplayControl } from "@/components/account/QuietDisplayControl";
import type { KidHomeMessage } from "@/i18n/kid-home";

interface Chore {
  id: string;
  title: string;
  /** The parent's instructions, shown under the title (owner review 2026-11-19). */
  description?: string | null;
  /**
   * The chore's photo. On an open chore this is the parent's reference
   * picture; it is not shown once the chore is done (it may then be proof).
   */
  photo_url?: string | null;
  due_date: string;
  status: string;
  points?: number;
  verified_notes?: string | null;
  /** Picture routines (#272). */
  icon?: string | null;
  routine?: string | null;
  routine_order?: number | null;
  /** Offline tick preconditions (#162): who it is for, and its completion epoch. */
  assigned_to?: string | null;
  preparation_epoch?: number | null;
}

interface Event {
  id: string;
  title: string;
  start_time: string;
  end_time?: string;
  /** No time of day (src/lib/all-day.ts). */
  all_day?: boolean;
  location?: string | null;
}

interface Reward {
  id: string;
  name: string;
  cost: number;
  description?: string | null;
  status?: "available" | "claimed" | "approved" | "redeemed";
}

interface KidHomeProps {
  preparationContext?: OwnPreparationContext;
  user: {
    id?: string;
    name?: string;
    role?: UserRole;
    avatar_url?: string | null;
    xp?: number | null;
    level?: number | null;
    family_id?: string | null;
  };
  workPreviewLimited?: boolean;
  chores: Chore[];
  events: Event[];
  rewards: Reward[];
}

// Both helpers use the viewer's zone, so they are only called after hydration
// (useLocalNow is non-null): the server renders in UTC (O-31).
function formatRelativeDate(
  dateStr: string,
  now: Date,
  locale: string,
  labels: Readonly<{ today: string; tomorrow: string }>,
): string {
  const date = new Date(dateStr);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (date.toDateString() === now.toDateString()) return labels.today;
  if (date.toDateString() === tomorrow.toDateString()) return labels.tomorrow;
  return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

function formatTime(dateStr: string, locale: string): string {
  return new Date(dateStr).toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
}

const OPEN_STATUSES = new Set(["pending", "in_progress", "overdue"]);
const isOpen = (c: Chore) => OPEN_STATUSES.has(c.status);

/** "Was due yesterday" / "Was due Jan 3": a plain fact, no scolding (BRAND.md). */
function wasDueLabel(
  dueDate: string,
  now: Date,
  locale: string,
  labels: Readonly<{
    today: string;
    yesterday: string;
    wasDue: (date: string) => string;
  }>,
): string {
  const day = toDateOnlyUTC(dueDate);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const label =
    day === toDateOnlyLocal(now)
      ? labels.today
      : day === toDateOnlyLocal(yesterday)
        ? labels.yesterday
        : formatDateOnly(dueDate, undefined, locale);
  return labels.wasDue(label);
}

/** How long the "You did it!" celebration stays before settling into "All done". */
export const CELEBRATE_MS = 6000;

// XP threshold to level up from `level` — shared with the server logic
// (gamification.ts xpForNextLevel) so the ring matches awardChoreXP.
const xpForLevel = xpForNextLevel;

/** How many open chores a group (today's, or earlier ones) shows at a time. */
export const MISSIONS_AT_ONCE = 3;

/**
 * The rows a chore group shows: up to `cap` chores that are still open here,
 * plus any the child ticked on this page (they stay, ticked, where they were).
 * So ticking a visible chore brings the next open one in without a reload,
 * and the list never shows more than `cap` things still to do. The order of
 * `list` is kept.
 */
export function visibleMissions<T extends { id: string }>(
  list: T[],
  tickedHere: ReadonlySet<string>,
  cap: number = MISSIONS_AT_ONCE,
): T[] {
  let open = 0;
  return list.filter((c) => {
    if (tickedHere.has(c.id)) return true;
    if (open >= cap) return false;
    open += 1;
    return true;
  });
}

/** "Casey Smith" → "Casey": a kid is greeted by first name. */
export function firstName(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}

export default function KidHome({
  user,
  chores: serverChores,
  events,
  rewards,
  workPreviewLimited = false,
  preparationContext = {},
}: KidHomeProps) {
  const displayLocale = useDisplayLocale();
  const kidHomeText = useKidHomeText();
  const rewardsText = useRewardsText();
  // Teens get plain wording ("To do", "340 pts", no sparkles or "superstar");
  // children keep the playful tone (owner review 2026-11-19).
  const teen = user.role === "teen";
  const tone = (
    childKey: KidHomeMessage,
    teenKey: KidHomeMessage,
    params?: Record<string, string | number>,
  ) => kidHomeText(teen ? teenKey : childKey, params);
  const pointsUnit = (count: number) =>
    rewardsText(count === 1 ? "point" : "points");
  const pointsLabel = (count: number) =>
    teen
      ? kidHomeText("teenPoints", { count })
      : `${count} ${pointsUnit(count)}`;
  const [celebratingReward, setCelebratingReward] = useState<string | null>(
    null,
  );
  const [claimingReward, setClaimingReward] = useState(false);
  const rewardClaimKeys = useRef(new Map<string, string>());
  const rewardsEnabled = useFeatureEnabled("rewards");
  const canViewFamilyRewards = canRoleAccessPath(
    user.role,
    "/dashboard/rewards",
  );
  // Points & streaks (#248). When off the server also omits xp/level and the
  // chores' points, so this only decides what to draw.
  const { quiet } = useDisplayPreferences();
  const gamificationEnabled = useFeatureEnabled("gamification");
  const gamification = gamificationEnabled && !quiet;
  const [showToday, setShowToday] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const [showCatchup, setShowCatchup] = useState(false);
  const [completedChores, setCompletedChores] = useState<Set<string>>(
    new Set(),
  );
  const latestServerChores = useRef(serverChores);
  useLayoutEffect(() => {
    latestServerChores.current = serverChores;
  });
  // A successful Undo can follow refreshed completed props. Keep its server-
  // accepted reopen visible until the next refresh; verified rows always win.
  const [reopenedChores, setReopenedChores] = useState<{
    from: Chore[];
    rows: Map<string, Chore>;
  } | null>(null);
  const chores =
    reopenedChores?.from === serverChores
      ? [
          ...serverChores.map((c) =>
            reopenedChores.rows.has(c.id) && c.status === "completed"
              ? { ...c, status: "pending" }
              : c,
          ),
          // Bounded previews may omit a just-completed catch-up row. Restore only
          // the known snapshot after the server accepts Undo, never inferred work.
          ...Array.from(reopenedChores.rows.values()).filter(
            (c) => !serverChores.some((row) => row.id === c.id),
          ),
        ]
      : serverChores;
  const pendingCompletions = useRef(new Set<string>());
  const router = useRouter();
  const { addToast, removeToast } = useToast();
  // Offline "mark done" (#162): ticks saved on this device until they sync.
  const choreSync = useChoreCompletionSync(user.id, {
    onSynced: (choreId) => {
      setCompletedChores((prev) => new Set([...prev, choreId]));
      router.refresh();
    },
    onRefused: (choreId, code) => {
      setCompletedChores((prev) => {
        const next = new Set(prev);
        next.delete(choreId);
        return next;
      });
      const title = latestServerChores.current?.find(
        (c) => c.id === choreId,
      )?.title;
      addToast({
        type: "error",
        title: title
          ? kidHomeText("syncRefusedTitle", { title })
          : kidHomeText("markDoneError"),
        message: kidHomeText(kidSyncRefusedMessage(code)),
      });
      router.refresh();
    },
  });
  const savedIds = choreSync.savedIds;
  // Ticked here: settled on this page, or saved offline and waiting to sync.
  const tickedChores =
    savedIds.size > 0
      ? new Set([...completedChores, ...savedIds])
      : completedChores;
  // Fresh server rows replace settled ticks (including a parent's send-back),
  // but a refresh cannot cancel the optimistic state of an in-flight write.
  useEffect(() => {
    setCompletedChores((prev) =>
      prev.size > 0
        ? new Set([...prev].filter((id) => pendingCompletions.current.has(id)))
        : prev,
    );
  }, [serverChores]);
  // Rewards claimed on this screen: hidden at once (a second tap would 409)
  // until router.refresh() brings the server's list.
  const [claimedRewards, setClaimedRewards] = useState<Set<string>>(new Set());
  // XP balance returned by the claim, until fresh props arrive. Keyed to the
  // prop it replaced so a later refresh always wins.
  const [xpAfterClaim, setXpAfterClaim] = useState<{
    from: number | null | undefined;
    xp: number;
  } | null>(null);
  // Finishing the last to-do on this page (O-42): a short "You did it!" burst
  // that settles into the "All done for today!" card. Only shown while
  // nothing is left, so an Undo (or a failed tick) takes it away again.
  const [celebration, setCelebration] = useState<"burst" | "settled" | null>(
    null,
  );
  const celebrateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const celebrationRef = useRef<HTMLDivElement>(null);
  const showUndo = useUndoToast();
  // A short page can end (the Rewards card) right where the Undo card sits:
  // while one shows, reserve its height below the content and lift the end
  // clear of it, so nothing is ever hidden under the card.
  const contentRef = useRef<HTMLDivElement>(null);
  const undoRoom = useKeepClearOfUndoToast(contentRef);

  const userXp =
    xpAfterClaim && xpAfterClaim.from === user.xp
      ? xpAfterClaim.xp
      : (user.xp ?? 0);
  const userLevel = user.level ?? 1;
  // Threshold to reach level+1 is xpForNextLevel(level) = 100 * level
  const xpNextLevel = xpForLevel(userLevel);
  const xpProgress = Math.min(userXp / xpNextLevel, 1);

  // Picture routines (#272): the child's chores due today that belong to a
  // routine, grouped and in step order. Done steps stay (shown ticked).
  // Routine steps on other days (a daily routine's later occurrences, or
  // yesterday's) are not mixed in; older open steps have a catch-up group.
  const inRoutine = (c: Chore) => normalizeRoutineName(c.routine) !== null;
  // "Today" is the viewer's local day, unknown on the server (O-31): until
  // hydration everything day-based is left out and a placeholder holds its
  // place, so the server HTML and the first client render match.
  const now = useLocalNow();
  const routineChores = now
    ? (chores ?? []).filter((c) => inRoutine(c) && isDueToday(c.due_date, now))
    : [];
  const { routines } = groupByRoutine(routineChores);

  // Missions are the child's open chores due on their local today — three
  // still-to-do at a time, with Show more for the rest of the bounded server
  // preview. Ticking one brings the next in (visibleMissions); the ticked row
  // stays with its "You did it!".
  // Recurring chores keep future copies, so the due day matters, not just the
  // status. Routine steps show above as picture cards, so they are never
  // repeated here. Earlier open chores get their own small group, and
  // tomorrow's are a read-only peek; neither counts as today's missions.
  const todayKey = now ? toDateOnlyLocal(now) : null;
  const tomorrow = now ? new Date(now.getTime()) : null;
  tomorrow?.setDate(tomorrow.getDate() + 1);
  const tomorrowKey = tomorrow ? toDateOnlyLocal(tomorrow) : null;
  const openChores = todayKey
    ? (chores ?? []).filter((c) => isOpen(c) && !inRoutine(c))
    : [];
  const allTodayChores = openChores.filter(
    (c) => toDateOnlyUTC(c.due_date) === todayKey,
  );
  const todayChores = showToday
    ? allTodayChores
    : visibleMissions(allTodayChores, tickedChores);
  const hiddenToday = allTodayChores.length - todayChores.length;
  const allEarlierChores = openChores
    .filter((c) => toDateOnlyUTC(c.due_date) < (todayKey ?? ""))
    // Most recent first.
    .sort((a, b) =>
      toDateOnlyUTC(b.due_date).localeCompare(toDateOnlyUTC(a.due_date)),
    );
  const earlierChores = showEarlier
    ? allEarlierChores
    : visibleMissions(allEarlierChores, tickedChores);
  const hiddenEarlier = allEarlierChores.length - earlierChores.length;
  const allCatchupChores = todayKey
    ? (chores ?? [])
        .filter(
          (c) =>
            inRoutine(c) && isOpen(c) && toDateOnlyUTC(c.due_date) < todayKey,
        )
        .sort(
          (a, b) =>
            toDateOnlyUTC(b.due_date).localeCompare(
              toDateOnlyUTC(a.due_date),
            ) ||
            (a.routine_order ?? 99) - (b.routine_order ?? 99) ||
            a.id.localeCompare(b.id),
        )
    : [];
  const catchupChores = showCatchup
    ? allCatchupChores
    : visibleMissions(allCatchupChores, tickedChores);
  const hiddenCatchup = allCatchupChores.length - catchupChores.length;
  const tomorrowChores = openChores
    .filter((c) => toDateOnlyUTC(c.due_date) === tomorrowKey)
    .slice(0, 3);
  // Done by the child and waiting for a parent's check (status `completed`).
  // They used to vanish from this page, so a finished chore looked undone or
  // lost (owner review 2026-11-19). Today's routine steps show this on their
  // own picture card instead. The server reads only the viewer's own rows.
  const waitingChores = now
    ? (chores ?? [])
        .filter(
          (c) =>
            c.status === "completed" &&
            !(inRoutine(c) && isDueToday(c.due_date, now)),
        )
        .sort(
          (a, b) =>
            toDateOnlyUTC(a.due_date).localeCompare(toDateOnlyUTC(b.due_date)) ||
            a.id.localeCompare(b.id),
        )
    : [];

  // Everything the child can still tick here: open chores due today or
  // earlier (all of them, not just the few shown) and today's routine steps.
  const todoIds = [
    ...allCatchupChores.map((c) => c.id),
    ...openChores
      .filter((c) => toDateOnlyUTC(c.due_date) <= (todayKey ?? ""))
      .map((c) => c.id),
    ...routineChores
      .filter((c) => c.status !== "completed" && c.status !== "verified")
      .map((c) => c.id),
  ];
  const remainingTodos = todoIds.filter(
    (id) => !tickedChores.has(id),
  ).length;
  const finishedHere =
    !!now &&
    !workPreviewLimited &&
    celebration !== null &&
    todoIds.length > 0 &&
    remainingTodos === 0;
  // Read after a tick's request returns, so it sees that tick's optimistic state.
  const remainingRef = useRef(remainingTodos);
  useEffect(() => {
    remainingRef.current = remainingTodos;
  });
  useEffect(
    () => () => {
      if (celebrateTimer.current) clearTimeout(celebrateTimer.current);
    },
    [],
  );
  // The card appears below the list the child just finished: bring it into
  // view (gently, unless they asked for reduced motion), with its bottom
  // above the Undo card. Measured by hand: Chromium's
  // scrollIntoView({ block: 'nearest' }) left a card that was already on
  // screen where it was, ignoring its scroll margin, so "All done for today."
  // sat under the Undo card. The scroll margins (scroll-mt/-mb) set the room.
  useEffect(() => {
    if (!finishedHere || celebration !== "burst") return;
    const card = celebrationRef.current;
    if (!card) return;
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const style = window.getComputedStyle(card);
    const roomBelow = parseFloat(style.scrollMarginBottom) || 0;
    const roomAbove = parseFloat(style.scrollMarginTop) || 0;
    const rect = card.getBoundingClientRect();
    // Scroll up by what is hidden at the bottom...
    let up = rect.bottom + roomBelow - window.innerHeight;
    // ...and if that brings the end of the page (the Rewards card) on screen,
    // far enough that it clears the Undo card too...
    const endBottom = contentRef.current?.getBoundingClientRect().bottom;
    if (
      endBottom !== undefined &&
      endBottom - Math.max(up, 0) < window.innerHeight
    ) {
      up = Math.max(up, endBottom + roomBelow - window.innerHeight);
    }
    // ...but never past the card's top.
    up = Math.min(up, rect.top - roomAbove);
    if (up > 0)
      window.scrollBy?.({ top: up, behavior: reduce ? "auto" : "smooth" });
  }, [finishedHere, celebration]);

  // Today's events (the viewer's local day) — up to 2
  const todayEvents = todayKey
    ? (events ?? [])
        .filter((e) => (e.all_day ? allDayCovers({ start: e.start_time, end: e.end_time ?? e.start_time }, todayKey) : toDateOnlyLocal(new Date(e.start_time)) === todayKey))
        .slice(0, 2)
    : [];

  // Keep several rewards visible so children can choose what to work toward.
  // A claimed row stays visible through its short celebration, then disappears
  // from this bounded preview after the server refresh.
  const availableRewards = (rewards ?? []).filter(
    (r) => r.status === "available" && !claimedRewards.has(r.id),
  );
  // The viewer's own claims stay visible until a parent approves them
  // (owner review 2026-11-19). The server sends only rewards this viewer
  // claimed; one claimed on this screen shows here until the refresh lands.
  const claimedRewardRows = (rewards ?? []).filter(
    (r) =>
      r.status === "claimed" ||
      (r.status === "available" && claimedRewards.has(r.id)),
  );

  const rewardClaimKey = (rewardId: string) => {
    const existing = rewardClaimKeys.current.get(rewardId);
    if (existing) return existing;
    const key = newIdempotencyKey();
    rewardClaimKeys.current.set(rewardId, key);
    return key;
  };

  const parseClaimResult = (
    value: unknown,
    expectedRewardId: string,
  ): { rewardId: string; xp: number } | null => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    const data = value as { reward?: unknown; xp?: unknown };
    if (
      !data.reward ||
      typeof data.reward !== "object" ||
      Array.isArray(data.reward)
    )
      return null;
    const reward = data.reward as {
      id?: unknown;
      status?: unknown;
      claimed_by?: unknown;
      family_id?: unknown;
    };
    if (
      typeof reward.id !== "string" ||
      reward.id !== expectedRewardId ||
      reward.status !== "claimed" ||
      typeof user.id !== "string" ||
      typeof reward.claimed_by !== "string" ||
      reward.claimed_by !== user.id ||
      (reward.family_id !== undefined &&
        (typeof reward.family_id !== "string" ||
          reward.family_id !== user.family_id)) ||
      typeof data.xp !== "number" ||
      !Number.isFinite(data.xp) ||
      data.xp < 0
    )
      return null;
    return { rewardId: reward.id, xp: data.xp };
  };

  const rewardClaimNoticeId = (rewardId: string) =>
    `kid-reward-claim:${user.id ?? ""}:${rewardId}`;

  async function handleClaimReward(rewardId: string) {
    if (claimingReward) return;
    setClaimingReward(true);
    const key = rewardClaimKey(rewardId);
    try {
      const res = await fetch("/api/rewards/claim", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [IDEMPOTENCY_HEADER]: key,
        },
        body: JSON.stringify({ rewardId }),
      });
      if (res.ok) {
        // The claim spent XP: show the new balance now (the response carries
        // it), then drop the claimed reward and reload server data once the
        // celebration ends, so it is never offered again.
        const data = parseClaimResult(
          await res.json().catch(() => null),
          rewardId,
        );
        if (!data) {
          addToast({
            id: rewardClaimNoticeId(rewardId),
            type: "error",
            title: rewardsText("recoveryTitle"),
            message: rewardsText("recoveryDescription"),
          });
          return;
        }
        removeToast(rewardClaimNoticeId(rewardId));
        rewardClaimKeys.current.delete(rewardId);
        setXpAfterClaim({ from: user.xp, xp: data.xp });
        setCelebratingReward(rewardId);
        setTimeout(() => {
          setCelebratingReward(null);
          setClaimedRewards((prev) => new Set([...prev, rewardId]));
          router.refresh();
        }, 2000);
      } else {
        await res.json().catch(() => null);
        addToast({
          id: rewardClaimNoticeId(rewardId),
          type: "error",
          title: rewardsText("claimErrorTitle"),
          message: rewardsText("claimErrorDescription"),
        });
      }
    } catch {
      // Offline or the request failed: say so instead of an unhandled rejection.
      addToast({
        id: rewardClaimNoticeId(rewardId),
        type: "error",
        title: rewardsText("connectionErrorTitle"),
        message: rewardsText("connectionErrorDescription"),
      });
    } finally {
      setClaimingReward(false);
    }
  }

  async function handleChoreToggle(choreId: string, alreadyDone: boolean) {
    if (
      alreadyDone ||
      tickedChores.has(choreId) ||
      pendingCompletions.current.has(choreId)
    )
      return;
    const snapshot = (chores ?? []).find((c) => c.id === choreId);
    if (!snapshot) return;
    pendingCompletions.current.add(choreId);
    setCompletedChores((prev) => new Set([...prev, choreId]));
    const rollback = () =>
      setCompletedChores((prev) => {
        const next = new Set(prev);
        next.delete(choreId);
        return next;
      });
    const connectionFailed = () => {
      rollback();
      addToast({
        type: "error",
        title: kidHomeText("markDoneError"),
        message: kidHomeText("connectionError"),
      });
    };
    // Offline (or the connection dropped mid-tap): save it on this device and
    // let the queue sync it (#162). The row then says "Saved, will sync".
    let savedOffline = false;
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        savedOffline =
          (await choreSync.queueCompletion(snapshot)) === "queued";
        if (!savedOffline) {
          connectionFailed();
          return;
        }
      } else {
        let res: Response | null = null;
        try {
          res = await fetch("/api/chores/complete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ choreId }),
          });
        } catch {
          savedOffline =
            (await choreSync.queueCompletion(snapshot)) === "queued";
          if (!savedOffline) {
            connectionFailed();
            return;
          }
        }
        // fetch only rejects on network failure; a 4xx/5xx must also undo the
        // optimistic tick, or the chore looks done while the server disagrees.
        if (res && !res.ok) {
          rollback();
          addToast({
            type: "error",
            title: kidHomeText("markDoneError"),
            message: kidHomeText(kidMarkDoneMessage(res.status)),
          });
          return;
        }
      }
    } finally {
      pendingCompletions.current.delete(choreId);
    }
    // Read the server again after a saved tick: a refresh asked for earlier
    // (an Undo, say) may have read the list before this tick and would
    // otherwise be the last word, putting the chore back as not done.
    if (!savedOffline) router.refresh();
    // That was the last one: celebrate, then settle into "All done".
    if (remainingRef.current === 0) {
      setCelebration("burst");
      if (celebrateTimer.current) clearTimeout(celebrateTimer.current);
      celebrateTimer.current = setTimeout(
        () => setCelebration((c) => (c === "burst" ? "settled" : c)),
        CELEBRATE_MS,
      );
    }
    // Undo over confirm (#269): a mis-tap is one tap to reverse.
    const title = (chores ?? []).find((c) => c.id === choreId)?.title;
    showUndo({
      title: title ? kidHomeText("doneToast", { title }) : kidHomeText("done"),
      message: savedOffline
        ? kidHomeText("savedOffline")
        : kidHomeText("parentWillCheck"),
      onUndo: async () => {
        // Never sent: Undo just drops the saved tick. Once a send was tried it
        // may already be done on the server, so undo it there.
        if (savedOffline && (await choreSync.cancel(choreId))) {
          rollback();
          return;
        }
        const result = await setChoreDone(choreId, false);
        if (result.ok) {
          if (savedOffline) await choreSync.forget(choreId);
          rollback();
          const from = latestServerChores.current;
          setReopenedChores((prev) => ({
            from,
            rows: new Map([
              ...(prev?.from === from ? prev.rows : []),
              [choreId, { ...snapshot, status: "pending" }],
            ]),
          }));
          router.refresh();
        } else
          addToast({
            type: "error",
            title: kidHomeText("undoError"),
            message: result.message,
          });
      },
    });
  }

  function renderMission(chore: Chore, note?: string) {
    const baseDone =
      chore.status === "completed" || chore.status === "verified";
    const savedHere = !baseDone && savedIds.has(chore.id);
    const isDone = baseDone || tickedChores.has(chore.id);
    const description = chore.description?.trim() || null;
    // Display only: a chore with no picture gets one guessed from its title.
    const picture = chore.icon ?? suggestRoutineIconForTitle(chore.title);
    const titleId = `mission-title-${chore.id}`;
    return (
      <div
        className="flex w-full items-center"
        data-testid="kid-mission"
        data-chore-id={chore.id}
        data-sync-state={savedHere ? "pending" : undefined}
      >
        <button
          type="button"
          onClick={() => handleChoreToggle(chore.id, isDone)}
          disabled={isDone}
          className={cn(
            "flex-1 min-w-0 flex flex-wrap items-center gap-3 px-4 py-3 min-h-[64px] text-left",
            "transition-colors duration-200 motion-reduce:transition-none",
            !isDone && "active:bg-[var(--surface-fill-secondary)]",
          )}
        >
          {/* Big check circle. Only the check and title fade when done, so
              "You did it!" keeps its full sage contrast. */}
          <div
            className={cn(
              "w-8 h-8 rounded-full border-2 flex items-center justify-center shrink-0 transition-all duration-300",
              isDone && "opacity-60",
              isDone
                ? "bg-success border-success animate-check-pop"
                : "border-label-tertiary",
            )}
          >
            {isDone && (
              <svg className="w-4 h-4 text-white" viewBox="0 0 12 12" fill="none">
                <path
                  d="M2 6l3 3 5-5"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>
          {picture && (
            <span
              aria-hidden="true"
              data-testid="mission-picture"
              data-icon={picture}
              className={cn("shrink-0", isDone && "opacity-60")}
            >
              <RoutineIcon
                icon={picture}
                className="h-10 w-10 text-label-primary"
              />
            </span>
          )}
          <div className={cn("flex-1 min-w-0", isDone && "opacity-60")}>
            <div
              id={titleId}
              className={cn(
                "text-[17px] font-medium leading-snug [overflow-wrap:anywhere]",
                isDone
                  ? "text-label-tertiary line-through"
                  : "text-label-primary",
              )}
            >
              {chore.title}
            </div>
            {description && (
              <div
                className="text-footnote text-label-secondary mt-0.5 whitespace-pre-line [overflow-wrap:anywhere]"
                data-testid="mission-description"
              >
                {description}
              </div>
            )}
            {!isDone && chore.photo_url && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={chore.photo_url}
                alt={kidHomeText("referencePhoto")}
                data-testid="mission-photo"
                className="mt-2 h-20 w-20 rounded-[var(--radius-md)] object-cover bg-[var(--surface-fill)]"
              />
            )}
            {preparationContext[chore.id] && (
              <OwnPreparationNote
                title={preparationContext[chore.id].eventTitle}
              />
            )}
            {note && (
              <div className="text-footnote text-label-secondary mt-1">
                {note}
              </div>
            )}
            {!isDone && chore.verified_notes?.trim() && (
              <div className="text-footnote text-label-secondary mt-1 [overflow-wrap:anywhere]">
                <span className="block font-semibold">
                  {kidHomeText("haveAnotherGo")}
                </span>
                <span className="block">{chore.verified_notes.trim()}</span>
              </div>
            )}
            {gamification && chore.points && (
              <div className="flex items-center gap-1 mt-1">
                <Star className="w-3.5 h-3.5 text-brand-mustard fill-brand-mustard" />
                <span className="text-footnote text-label-secondary">
                  {pointsLabel(chore.points)}
                </span>
              </div>
            )}
          </div>
          {isDone && (
            <span className="text-body text-success-text font-medium shrink-0">
              {tone("didIt", "teenDone")}
            </span>
          )}
          {savedHere && (
            <span
              role="status"
              className="basis-full text-footnote text-label-secondary"
            >
              {kidHomeText("savedWillSync")}
            </span>
          )}
        </button>
        <ReadAloudButton
          text={[chore.title, description].filter(Boolean).join(". ")}
          label={kidHomeText("readAloud")}
          describedBy={titleId}
          className="mr-2"
        />
      </div>
    );
  }

  function renderWaiting(chore: Chore) {
    return (
      <div className="flex items-start gap-3 px-4 py-3 min-h-[56px]">
        <Hourglass
          className="mt-0.5 h-5 w-5 shrink-0 text-label-secondary"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-body text-label-primary [overflow-wrap:anywhere]">
            {chore.title}
          </p>
          <p className="text-footnote text-label-secondary">
            {kidHomeText("waitingRow")}
            {gamification && chore.points
              ? ` · ${tone("waitingPoints", "teenWaitingPoints", {
                  count: chore.points,
                })}`
              : null}
          </p>
        </div>
      </div>
    );
  }

  return (
    // The shell reserves bottom-tab clearance once. The measured undoRoom
    // spacer below still protects the last row while an Undo card is visible.
    <div className="mx-auto max-w-4xl">
      <header className="mb-5 flex items-center justify-between gap-4">
        <h1 className="min-w-0 font-display text-[30px] font-semibold leading-tight tracking-tight text-label-primary [overflow-wrap:anywhere] md:text-[40px]">
          {kidHomeText("greeting", {
            name: firstName(user?.name) ?? kidHomeText("greetingFallback"),
          })}
        </h1>
        <Avatar name={user?.name ?? "?"} src={user?.avatar_url} size="lg" />
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ExplorePanel role={user.role ?? "child"} />
        {/* A child's home keeps the one main job first (owner review
            2026-11-19): Quiet view moved to their user menu. Teens keep it
            here and in their own Settings. */}
        {gamificationEnabled && teen && <QuietDisplayControl compact />}
      </div>

      <div ref={contentRef} className="space-y-5 md:space-y-6">
        {workPreviewLimited && (
          <p role="status" className="text-footnote text-label-secondary">
            {kidHomeText("limitedWork")}
          </p>
        )}

        {/* Picture routines (#272): first, because they say what to do next. */}
        {routines.length > 0 && (
          <KidRoutines
            preparationContext={preparationContext}
            routines={routines}
            tickedIds={tickedChores}
            savedIds={savedIds}
            onComplete={(id) => {
              const chore = routineChores.find((c) => c.id === id);
              if (chore)
                handleChoreToggle(
                  id,
                  chore.status === "completed" || chore.status === "verified",
                );
            }}
          />
        )}

        {/* Today's Chores */}
        {todayChores.length > 0 && (
          <section>
            <p className="section-header">
              {tone("todayMissions", "teenTodo")}
            </p>
            <div className="list-inset" id="today-missions">
              {todayChores.map((chore, i) => (
                <div
                  key={chore.id}
                  className={cn(i === todayChores.length - 1 && "border-b-0")}
                >
                  {renderMission(chore)}
                </div>
              ))}
            </div>
            {(showToday || hiddenToday > 0) && (
              <button
                type="button"
                aria-controls="today-missions"
                aria-expanded={showToday}
                onClick={() => setShowToday((show) => !show)}
                className="min-h-[44px] px-4 text-body text-label-primary focus-visible:outline"
              >
                {showToday
                  ? kidHomeText("showLess")
                  : kidHomeText("showMore", { count: hiddenToday })}
              </button>
            )}
          </section>
        )}

        {/* Earlier open chores: their own small group, most recent first, tickable */}
        {earlierChores.length > 0 && (
          <section>
            <p className="section-header">
              {tone("stillToDo", "teenOverdue")}
            </p>
            <div className="list-inset" id="earlier-missions">
              {earlierChores.map((chore, i) => (
                <div
                  key={chore.id}
                  className={cn(i === earlierChores.length - 1 && "border-b-0")}
                >
                  {now &&
                    renderMission(
                      chore,
                      wasDueLabel(chore.due_date, now, displayLocale, {
                        today: kidHomeText("today"),
                        yesterday: kidHomeText("yesterday"),
                        wasDue: (date) => kidHomeText("wasDue", { date }),
                      }),
                    )}
                </div>
              ))}
            </div>
            {(showEarlier || hiddenEarlier > 0) && (
              <button
                type="button"
                aria-controls="earlier-missions"
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier((show) => !show)}
                className="min-h-[44px] px-4 text-body text-label-primary focus-visible:outline"
              >
                {showEarlier
                  ? kidHomeText("showLess")
                  : kidHomeText("showMore", { count: hiddenEarlier })}
              </button>
            )}
          </section>
        )}

        {/* Catch-up keeps older occurrences separate from today's picture sequence. */}
        {catchupChores.length > 0 && (
          <section aria-labelledby="routine-catchup-heading">
            <h2 id="routine-catchup-heading" className="section-header">
              {kidHomeText("routineCatchup")}
            </h2>
            <p className="text-footnote text-label-secondary mb-2">
              {kidHomeText("catchupDescription")}
            </p>
            <div className="list-inset" id="routine-catchup-work">
              {catchupChores.map((chore) => (
                <div key={chore.id}>
                  {now &&
                    renderMission(
                      chore,
                      `${chore.routine?.trim()} · ${wasDueLabel(
                        chore.due_date,
                        now,
                        displayLocale,
                        {
                          today: kidHomeText("today"),
                          yesterday: kidHomeText("yesterday"),
                          wasDue: (date) => kidHomeText("wasDue", { date }),
                        },
                      )}`,
                    )}
                </div>
              ))}
            </div>
            {(showCatchup || hiddenCatchup > 0) && (
              <button
                type="button"
                aria-controls="routine-catchup-work"
                aria-expanded={showCatchup}
                onClick={() => setShowCatchup((show) => !show)}
                className="min-h-[44px] px-4 text-body text-label-primary focus-visible:outline"
              >
                {showCatchup
                  ? kidHomeText("showLess")
                  : kidHomeText("showMore", { count: hiddenCatchup })}
              </button>
            )}
          </section>
        )}

        {/* Before hydration the local day is unknown: hold the missions' place. */}
        {!now && (
          <section
            aria-label={kidHomeText("todayChores")}
            aria-busy="true"
            data-testid="kid-home-pending"
          >
            <div className="h-16 rounded-[var(--radius-xl)] bg-[var(--surface-fill)]" />
          </section>
        )}

        {/* Just ticked the last one (O-42): a short celebration, then the
            plain "All done" card. Inline, so nothing is blocked; the brand
            motion shows its still under reduced motion, data saver or dark. */}
        {finishedHere && celebration === "burst" && !quiet && (
          <div
            ref={celebrationRef}
            className="card-apple relative p-6 text-center animate-spring-up scroll-mt-20 scroll-mb-44 md:scroll-mb-4"
            role="status"
            data-testid="kid-celebration"
          >
            <button
              type="button"
              onClick={() => setCelebration("settled")}
              aria-label={kidHomeText("close")}
              className="absolute right-2 top-2 inline-flex h-11 w-11 items-center justify-center rounded-full text-label-tertiary hover:text-label-secondary"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
            <BrandMotion
              motion={MOTION.celebrate}
              play="immediate"
              className="mx-auto mb-3 h-auto w-[192px] rounded-[var(--radius-lg)] md:w-[224px]"
            />
            <p className="text-title-2 font-semibold text-label-primary">
              {tone("didIt", "teenDone")}
            </p>
            <p className="text-body text-label-secondary mt-1">
              {tone("allDoneToday", "teenAllDoneToday")}
            </p>
          </div>
        )}

        {finishedHere && (celebration === "settled" || quiet) && (
          <div
            className="card-apple p-6 text-center"
            data-testid="kid-all-done"
          >
            {!quiet && (
              <BrandMotion
                motion={MOTION.celebrate}
                className="mx-auto mb-3 h-auto w-[160px] rounded-[var(--radius-lg)] md:w-[192px]"
              />
            )}
            <p className="text-title-3 text-label-primary">
              {tone("allDoneForToday", "teenAllDoneForToday")}
            </p>
            <p className="text-subhead text-label-secondary mt-1">
              {tone("enjoyDay", "teenEnjoyDay")}
            </p>
          </div>
        )}

        {/* No chores state (a routine shows its own progress instead) */}
        {now &&
          !workPreviewLimited &&
          !finishedHere &&
          todayChores.length === 0 &&
          routines.length === 0 && (
            <div className="card-apple p-6 text-center">
              {!quiet && (
                <BrandMotion
                  motion={MOTION.celebrate}
                  className="mx-auto mb-3 h-auto w-[160px] rounded-[var(--radius-lg)] md:w-[192px]"
                />
              )}
              {earlierChores.length > 0 || catchupChores.length > 0 ? (
                // Not "all done" while older chores are still waiting above.
                <>
                  <p className="text-title-3 text-label-primary">
                    {tone("nothingNewToday", "teenNothingNewToday")}
                  </p>
                  <p className="text-subhead text-label-secondary mt-1">
                    {kidHomeText("finishAbove")}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-title-3 text-label-primary">
                    {tone("allDoneForToday", "teenAllDoneForToday")}
                  </p>
                  <p className="text-subhead text-label-secondary mt-1">
                    {tone("enjoyDay", "teenEnjoyDay")}
                  </p>
                </>
              )}
            </div>
          )}

        {/* Stars card — XP + level progress (only with Points & streaks on) */}
        {gamification && (
          <div className="rounded-[var(--radius-lg)] border border-[var(--surface-separator)] p-4 flex items-center gap-4">
            <ProgressRing
              progress={xpProgress}
              size={64}
              strokeWidth={6}
              color="var(--accent)"
            >
              <div className="flex flex-col items-center leading-none">
                <Star className="w-5 h-5 text-[var(--accent)] fill-current" />
                <span className="text-[16px] font-bold tabular-nums text-label-primary leading-none mt-0.5">
                  {userXp}
                </span>
              </div>
            </ProgressRing>
            <div className="flex-1 min-w-0">
              <p className="text-title-3 text-label-primary leading-tight font-semibold">
                {teen
                  ? kidHomeText("teenLevel", {
                      level: userLevel,
                      points: userXp,
                    })
                  : kidHomeText("level", { level: userLevel })}
              </p>
              <p className="text-subhead text-label-secondary mt-1">
                {tone("pointsToGo", "teenPointsToGo", {
                  count: xpNextLevel - userXp,
                })}
              </p>
              {!teen && (
              <div className="mt-3 flex items-center gap-1.5">
                {[...Array(Math.min(userLevel, 5))].map((_, i) => (
                  <Sparkles
                    key={i}
                    className="w-4 h-4 text-brand-mustard fill-brand-mustard"
                  />
                ))}
                {userLevel > 5 && (
                  <span className="text-footnote text-label-tertiary">
                    {kidHomeText("more", { count: userLevel - 5 })}
                  </span>
                )}
              </div>
              )}
            </div>
          </div>
        )}

        {/* Done and waiting for a parent's check: visible, never "undone". */}
        {waitingChores.length > 0 && (
          <section aria-labelledby="kid-waiting-heading" data-testid="kid-waiting">
            <h2 id="kid-waiting-heading" className="section-header">
              {kidHomeText("waitingHeading")}
            </h2>
            <ul className="list-inset">
              {waitingChores.map((chore) => (
                <li key={chore.id}>{renderWaiting(chore)}</li>
              ))}
            </ul>
          </section>
        )}

        {/* Tomorrow: a read-only peek, so "All done for today!" can be true */}
        {tomorrowChores.length > 0 && (
          <section>
            <p className="section-header">{kidHomeText("tomorrow")}</p>
            <ul className="list-inset">
              {tomorrowChores.map((chore, i) => (
                <li
                  key={chore.id}
                  className={cn(
                    "px-4 py-3 min-h-[44px] flex items-center text-body text-label-secondary",
                    i === tomorrowChores.length - 1 && "border-b-0",
                  )}
                >
                  <span className="truncate">{chore.title}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Coming up — events */}
        {todayEvents.length > 0 && (
          <section>
            <p className="section-header">{kidHomeText("comingUp")}</p>
            <div className="list-inset">
              {todayEvents.map((event, i) => (
                <ListRow
                  key={event.id}
                  icon={Calendar}
                  glyphColor="calendar"
                  title={event.title}
                  subtitle={
                    event.location
                      ? `${event.all_day ? kidHomeText("allDay") : formatTime(event.start_time, displayLocale)} · ${event.location}`
                      : event.all_day ? kidHomeText("allDay") : formatTime(event.start_time, displayLocale)
                  }
                  showChevron={false}
                  trailing={
                    <span className="text-footnote text-label-tertiary">
                      {now && event.all_day
                        ? kidHomeText("today")
                        : now &&
                        formatRelativeDate(
                          event.start_time,
                          now,
                          displayLocale,
                          {
                            today: kidHomeText("today"),
                            tomorrow: kidHomeText("tomorrow"),
                          },
                        )}
                    </span>
                  }
                  className={cn(i === todayEvents.length - 1 && "border-b-0")}
                />
              ))}
            </div>
          </section>
        )}

        {/* Rewards shelf — several choices stay visible so a child can choose
            a reachable reward or see what they are working toward. */}
        {rewardsEnabled && availableRewards.length > 0 && (
          <section aria-labelledby="kid-rewards-heading">
            <div className="mb-3 flex items-end justify-between gap-3">
              <div>
                <p id="kid-rewards-heading" className="section-header">
                  {rewardsText("claimable")}
                </p>
                <p className="text-footnote text-label-secondary">
                  {rewardsText("claimableHint")}
                </p>
              </div>
              {canViewFamilyRewards && (
                <Link
                  href="/dashboard/rewards"
                  className="min-h-[44px] inline-flex items-center text-footnote text-rewards"
                >
                  {rewardsText("allFamily")}
                </Link>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {availableRewards.map((reward) => {
                const celebratingThis = celebratingReward === reward.id;
                const canClaim = celebratingThis || reward.cost <= userXp;
                return (
                  <article key={reward.id} className="card-apple p-4 min-w-0">
                    <div className="flex items-center gap-3">
                      <div
                        className={cn(
                          "w-12 h-12 rounded-full bg-tint-rewards flex items-center justify-center shrink-0 transition-transform duration-300",
                          celebratingThis && !quiet && "scale-125",
                        )}
                      >
                        <Gift className="w-6 h-6 text-white" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-body text-label-primary font-medium [overflow-wrap:anywhere]">
                          {reward.name}
                        </p>
                        {reward.description && (
                          <p className="text-footnote text-label-secondary [overflow-wrap:anywhere] mt-0.5">
                            {reward.description}
                          </p>
                        )}
                        <div className="flex items-center gap-1 mt-1">
                          <Star className="w-3.5 h-3.5 text-brand-mustard fill-brand-mustard" />
                          <span className="text-footnote text-label-secondary">
                            {pointsLabel(reward.cost)}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleClaimReward(reward.id)}
                      disabled={claimingReward || celebratingThis || !canClaim}
                      className={cn(
                        "btn-primary mt-3 w-full min-h-[44px] px-4 py-2 text-body transition-all duration-200",
                        celebratingThis
                          ? quiet
                            ? "bg-success"
                            : "bg-success animate-check-pop"
                          : !canClaim
                            ? "bg-muted text-label-tertiary cursor-not-allowed"
                            : claimingReward
                              ? "opacity-50"
                              : "",
                      )}
                    >
                      {celebratingThis
                        ? rewardsText("claimedCelebration")
                        : canClaim
                          ? rewardsText("claim")
                          : rewardsText("needMore", {
                              points: reward.cost - userXp,
                              unit: pointsUnit(reward.cost - userXp),
                            })}
                    </button>
                    {celebratingThis && !quiet && (
                      <div className="mt-3 flex items-center justify-center gap-1 animate-spring-up">
                        {!teen && <span className="text-xl">🎉</span>}
                        <span className="text-title-3 text-success-text font-semibold">
                          {rewardsText("gotIt")}
                        </span>
                        {!teen && <span className="text-xl">🎉</span>}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* The viewer's own claims, until a parent approves them. */}
        {rewardsEnabled && claimedRewardRows.length > 0 && (
          <section
            aria-labelledby="kid-claimed-heading"
            data-testid="kid-claimed-rewards"
          >
            <h2 id="kid-claimed-heading" className="section-header">
              {kidHomeText("claimedHeading")}
            </h2>
            <ul className="list-inset">
              {claimedRewardRows.map((reward) => (
                <li
                  key={reward.id}
                  className="flex items-start gap-3 px-4 py-3 min-h-[56px]"
                >
                  <Hourglass
                    className="mt-0.5 h-5 w-5 shrink-0 text-label-secondary"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-body text-label-primary [overflow-wrap:anywhere]">
                      {reward.name}
                    </p>
                    <p className="text-footnote text-label-secondary">
                      {kidHomeText("claimedWaiting")}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {undoRoom > 0 && (
        <div
          aria-hidden="true"
          data-testid="undo-room"
          style={{ height: undoRoom }}
        />
      )}
    </div>
  );
}
