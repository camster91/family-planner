"use client";

import { useTranslation } from "@/i18n";
import {
  useListDetailText,
  englishListDetailText,
  type ListDetailText,
} from "@/i18n/list-detail";
import { QueueStorageRecovery } from "@/components/ui/queue-storage-recovery";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useListVersionSync } from "./use-list-version-sync";
import {
  SyncNotice as ReadSyncNotice,
  SyncAnnouncer,
  useNow,
} from "@/components/fridge/sync-status";
import { EditGroceryDialog, type EditableGrocery } from "./EditGroceryDialog";
import { ListItemTaskControl } from "./ListItemTaskControl";
import type { ListItemTaskView } from "@/lib/list-tasks";
import {
  Plus,
  Check,
  CheckSquare,
  CloudOff,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { IDEMPOTENCY_HEADER, newIdempotencyKey } from "@/lib/idempotency-key";
import {
  ListItemActions,
  ListItemMoreButton,
  type ListItemAction,
} from "./ListItemMenu";
import { splitListItems, splitItemText, type SplitItem } from "./split-items";
import { SwipeRow } from "@/components/ui/swipe-row";
import { Glyph } from "@/components/ui/glyph";
import { ProgressRing } from "@/components/ui/progress-ring";
import { InsetList, SectionHeader } from "@/components/ui/list-row";
import { EmptyState } from "@/components/ui/empty-state";
import { ILLUSTRATIONS } from "@/lib/brand-illustrations";
import type { ListType } from "@/types";
import type { CheckedQueuedOperation } from "@/lib/offline-queue";
import { useListItemSync, type SyncNotice } from "./use-list-item-sync";
import {
  buildGrocerySections,
  rowAmountText,
  isGroceryListType,
  storeSectionOf,
} from "@/lib/grocery-display";
import {
  GROCERY_SECTIONS,
  isGrocerySection,
  sectionNameKey,
  type GrocerySectionId,
} from "@/lib/grocery-sections";
import { MoveToSectionDialog, type MoveTarget } from "./MoveToSectionDialog";
import { useToast, useUndoToast } from "@/components/ui/toast";
import { PersonGroceryAdd } from "./PersonGroceryAdd";
import { useStoreSectionText } from "@/i18n/store-sections";

// -----------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------

interface Item {
  id: string;
  content: string;
  checked: boolean;
  updated_at?: string;
  /** Local recovery for a queued tick whose canonical row was removed. */
  removedElsewhere?: boolean;
  /** Delete response was lost; do not present the row as restored or deleted. */
  deleteUnknown?: boolean;
  /** Checked state captured before an ambiguous delete, for truthful Undo. */
  deleteWasChecked?: boolean;
  quantity: number;
  category: string | null;
  added_by: { name: string };
  checked_by?: { name: string };
  checked_at?: string;
  // Grocery fields (ADR-0007, #252); null on generic lists.
  amount?: number | null;
  unit?: string | null;
  ingredient_id?: string | null;
  ingredient_name?: string | null;
  recipe_title?: string | null;
  /** Resolved store section (#273); grocery/shopping lists only. */
  section?: string | null;
}

/** Store-section sorting for grocery/shopping lists (#273), delivered with the page. */
export interface SectionSortProps {
  /** `List.sort_by_section`. */
  enabled: boolean;
  /** Section ids in display order (learned walking order or the fixed order). */
  order: GrocerySectionId[];
  /** True when `order` was learned from the household's shopping trips. */
  learned: boolean;
  /** Household overrides for the names on this list: `{ name_key: section }`. */
  overrides: Record<string, GrocerySectionId>;
  /** Parent and teen may switch sorting on or off. */
  canChange: boolean;
}

const DEFAULT_SECTION_SORT: SectionSortProps = {
  enabled: true,
  order: [...GROCERY_SECTIONS],
  learned: false,
  overrides: {},
  canChange: false,
};

/** A row returned by POST /api/lists/items/create, shaped like the page's items. */
function toItem(raw: Record<string, unknown>): Item {
  return {
    id: String(raw.id),
    content: String(raw.content ?? ""),
    checked: raw.checked === true,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : undefined,
    quantity: typeof raw.quantity === "number" ? raw.quantity : 1,
    category: typeof raw.category === "string" ? raw.category : null,
    added_by: { name: "You" },
    amount: typeof raw.amount === "number" ? raw.amount : null,
    unit: typeof raw.unit === "string" ? raw.unit : null,
    ingredient_id:
      typeof raw.ingredient_id === "string" ? raw.ingredient_id : null,
    ingredient_name: null,
    recipe_title: null,
    section: typeof raw.section === "string" ? raw.section : null,
  };
}

interface ListDetailClientProps {
  version?: string;
  generatedAt?: string;
  listId: string;
  listName: string;
  listType: ListType;
  items: Item[];
  userId: string;
  /** Session generation captured with the server-rendered list. */
  ownerGeneration?: number;
  /** D9 (#102): deleting an item is parent-only. */
  canDeleteItems?: boolean;
  /** Editing or moving an item: parents and teens; a child only ticks. */
  canEditItems?: boolean;
  /** Store sections (#273); only used on grocery/shopping lists. */
  sectionSort?: SectionSortProps;
  /**
   * To-dos (default-off): each item's saved owner and due date by item id.
   * Undefined when the capability is off or the list is for groceries.
   */
  tasks?: Record<string, ListItemTaskView>;
  /** Parents and teens may set an owner and a due date. */
  canSetTasks?: boolean;
  paging?: {
    continued: boolean;
    firstHref: string;
    nextHref: string | null;
    versionQuery: string;
  };
}

// -----------------------------------------------------------------------
// Component
// -----------------------------------------------------------------------

/**
 * Buttons by key, filled by React's ref callbacks at commit and read only to
 * move focus from an event handler, never during render.
 */
function useButtonsByKey() {
  const buttons = React.useRef(new Map<string, HTMLButtonElement>());
  return React.useMemo(
    () => ({
      remember(key: string, node: HTMLButtonElement | null) {
        if (node) buttons.current.set(key, node);
        else buttons.current.delete(key);
      },
      focus(key: string) {
        buttons.current.get(key)?.focus();
      },
    }),
    [],
  );
}

export default function ListDetailClient({
  version,
  generatedAt,
  listId,
  listName,
  listType,
  items: initialItems,
  userId,
  ownerGeneration,
  canDeleteItems = true,
  canEditItems = true,
  sectionSort = DEFAULT_SECTION_SORT,
  tasks,
  canSetTasks = false,
  paging,
}: ListDetailClientProps) {
  const storeText = useStoreSectionText();
  const text = useListDetailText();
  const { locale } = useTranslation();
  const router = useRouter();
  // The one row whose "•••" actions are open, and each row's "•••" button so
  // closing the actions can put focus back on it.
  const [openMenu, setOpenMenu] = React.useState<string | null>(null);
  // Row "More" buttons, kept by item so closing a menu returns focus.
  const moreButtons = useButtonsByKey();
  // Idempotency keys for a several-items add, kept per item until it is saved
  // so retrying the rest after a failure cannot add an item twice.
  const addKeys = React.useRef(new Map<string, string>());
  const readSync = useListVersionSync({
    listId,
    version,
    generatedAt,
    versionQuery: paging?.versionQuery,
    refresh: () => router.refresh(),
    announcementMessage: text("listUpdated"),
  });
  const now = useNow(60_000);
  const [editTarget, setEditTarget] = React.useState<EditableGrocery | null>(
    null,
  );
  const [listItems, setListItems] = React.useState<Item[]>(initialItems);
  // Owner and due date as last saved here, by item id: what Undo puts back,
  // and what a restored (new) row shows before the next refresh.
  const [savedTasks, setSavedTasks] = React.useState<
    Record<string, ListItemTaskView>
  >({});
  const rememberTask = React.useCallback(
    (itemId: string, task: ListItemTaskView) =>
      setSavedTasks((prev) => ({ ...prev, [itemId]: task })),
    [],
  );
  const localDeletes = React.useRef(new Set<string>());
  const pendingDeletes = React.useRef(new Set<string>());
  const [heldDeletes, setHeldDeletes] = React.useState<Record<string, Item>>(
    {},
  );
  const [reconcilingDeletes, setReconcilingDeletes] = React.useState<
    Set<string>
  >(() => new Set());
  const [newItemText, setNewItemText] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const addingRef = React.useRef(false);
  const sortingRef = React.useRef(false);
  const movingRef = React.useRef(false);
  // Why the last "Add" failed; the typed text stays in the field.
  const [addError, setAddError] = React.useState<string | null>(null);
  const [recentlySynced, setRecentlySynced] = React.useState<Set<string>>(
    () => new Set(),
  );
  const { addToast } = useToast();
  const showUndo = useUndoToast();

  // Store sections (#273). Grouping is computed here from row data and the
  // overrides delivered with the page, so it needs no request (offline ticks).
  const isGrocery = isGroceryListType(listType);
  const [sortBySection, setSortBySection] = React.useState(sectionSort.enabled);
  const [sortPending, setSortPending] = React.useState(false);
  const [sortError, setSortError] = React.useState<string | null>(null);
  const [overrides, setOverrides] = React.useState<
    Record<string, GrocerySectionId>
  >(sectionSort.overrides);
  const [moveTarget, setMoveTarget] = React.useState<MoveTarget | null>(null);
  const [movePending, setMovePending] = React.useState(false);
  const [moveError, setMoveError] = React.useState<string | null>(null);
  const storeSort = isGrocery && sortBySection;
  const partialPage = Boolean(paging && (paging.continued || paging.nextHref));

  // Tick/untick goes through the offline queue (#162, OFFLINE_SYNC.md): the
  // item shows the queued state with a visible sync status until the server
  // confirms it; the server state changes only on confirmation.
  const sync = useListItemSync(userId, (itemId, checked, body) => {
    const serverItem = (
      body as { item?: { checked?: unknown; checked_at?: unknown } } | null
    )?.item;
    const confirmed =
      typeof serverItem?.checked === "boolean" ? serverItem.checked : checked;
    setListItems((prev) =>
      prev.map((i) =>
        i.id === itemId
          ? {
              ...i,
              checked: confirmed,
              checked_at:
                confirmed && typeof serverItem?.checked_at === "string"
                  ? serverItem.checked_at
                  : undefined,
              checked_by: confirmed ? i.checked_by : undefined,
            }
          : i,
      ),
    );
    router.refresh();
    setRecentlySynced((prev) => new Set(prev).add(itemId));
    window.setTimeout(() => {
      setRecentlySynced((prev) => {
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    }, 3000);
  });

  React.useLayoutEffect(() => {
    const queuedIds = new Set(sync.operations.map((op) => op.payload.itemId));
    const canonical = initialItems
      .filter((item) => !localDeletes.current.has(item.id))
      .map((item) =>
        heldDeletes[item.id]
          ? {
              ...item,
              deleteUnknown: true,
              deleteWasChecked: heldDeletes[item.id].deleteWasChecked,
            }
          : item,
      );
    const canonicalIds = new Set(initialItems.map((item) => item.id));
    setListItems((previous) => [
      ...canonical,
      ...Object.values(heldDeletes)
        .filter((item) => !canonicalIds.has(item.id))
        .map((item) => ({ ...item, deleteUnknown: true })),
      ...previous
        .filter(
          (item) =>
            // A missing row on a partial page is not evidence of deletion.
            // Exact pending operations remain in independent recovery controls.
            !partialPage &&
            !canonicalIds.has(item.id) &&
            queuedIds.has(item.id) &&
            !localDeletes.current.has(item.id),
        )
        .map((item) => ({ ...item, removedElsewhere: true })),
    ]);
    for (const id of localDeletes.current) {
      if (!pendingDeletes.current.has(id) && !canonicalIds.has(id))
        localDeletes.current.delete(id);
    }
  }, [initialItems, sync.operations, partialPage, heldDeletes]);

  // New saved sort settings from the server replace the local ones while
  // rendering (previous-value pattern).
  const [shownSectionSort, setShownSectionSort] = React.useState({
    enabled: sectionSort.enabled,
    overrides: sectionSort.overrides,
  });
  if (
    shownSectionSort.enabled !== sectionSort.enabled ||
    shownSectionSort.overrides !== sectionSort.overrides
  ) {
    setShownSectionSort({
      enabled: sectionSort.enabled,
      overrides: sectionSort.overrides,
    });
    setSortBySection(sectionSort.enabled);
    setOverrides(sectionSort.overrides);
  }

  const displayChecked = (item: Item) =>
    sync.stateFor(item.id)?.payload.checked ?? item.checked;

  // Progress
  const total = listItems.filter((item) => !item.removedElsewhere).length;
  const done = listItems.filter(
    (item) => !item.removedElsewhere && displayChecked(item),
  ).length;
  const progress = total > 0 ? done / total : 0;

  // Sections by store section in the household's order (#273), or by category
  // when sorting is off or the list is not a grocery list. Open rows for the
  // same ingredient are shown together within a section (ADR-0007 O-3).
  // Checked rows stay in their section at their list position.
  // To-do style lists (not groceries) keep done items below open ones.
  const sectionOf = (item: Item) => storeSectionOf(item, overrides);
  const orderedItems = isGrocery
    ? listItems
    : [
        ...listItems.filter((item) => !displayChecked(item)),
        ...listItems.filter((item) => displayChecked(item)),
      ];
  const sections = storeSort
    ? buildGrocerySections(orderedItems, displayChecked, {
        sectionOf,
        order: sectionSort.order,
        label: (key) => (isGrocerySection(key) ? storeText(key) : key),
      })
    : buildGrocerySections(orderedItems, displayChecked, {
        label: (key) => (key === "Other" ? text("other") : key),
      });
  // A lone "Other" header says nothing; store sections always keep theirs.
  const showSectionHeaders =
    storeSort || sections.length > 1 || sections[0]?.key !== "Other";

  const handleSortChange = async (next: boolean) => {
    if (sortingRef.current) return;
    sortingRef.current = true;
    setSortPending(true);
    setSortError(null);
    setSortBySection(next);
    try {
      const res = await fetch("/api/lists/section-sort", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ listId, sortBySection: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setSortBySection(!next);
      setSortError(text("sortFailed"));
    } finally {
      sortingRef.current = false;
      setSortPending(false);
    }
  };

  const openMove = (item: Item) => {
    const key = sectionNameKey(item.content);
    setMoveError(null);
    setMoveTarget({
      itemId: item.id,
      content: item.content,
      current: sectionOf(item),
      chosen: key in overrides,
    });
  };

  const handleMove = async (section: GrocerySectionId | null) => {
    if (!moveTarget || movingRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setMoveError(text("moveOffline"));
      return;
    }
    movingRef.current = true;
    setMovePending(true);
    setMoveError(null);
    try {
      const res = await fetch("/api/lists/items/section", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: moveTarget.itemId, section }),
      });
      const body = (await res.json().catch(() => null)) as {
        nameKey?: string;
        override?: string | null;
        sections?: Record<string, string>;
      } | null;
      if (!res.ok || !body?.nameKey) throw new Error(String(res.status));
      const moved = body.sections ?? {};
      setListItems((prev) =>
        prev.map((i) =>
          typeof moved[i.id] === "string" ? { ...i, section: moved[i.id] } : i,
        ),
      );
      setOverrides((prev) => {
        const next = { ...prev };
        if (isGrocerySection(body.override))
          next[body.nameKey!] = body.override;
        else delete next[body.nameKey!];
        return next;
      });
      setMoveTarget(null);
    } catch {
      setMoveError(text("moveFailed"));
    } finally {
      movingRef.current = false;
      setMovePending(false);
    }
  };

  const handleToggle = (itemId: string, checked: boolean) => {
    setRecentlySynced((prev) => {
      if (!prev.has(itemId)) return prev;
      const next = new Set(prev);
      next.delete(itemId);
      return next;
    });
    void sync.setChecked(itemId, checked);
  };

  const holdDeleteUnknown = (item: Item, wasChecked: boolean): Item => {
    const held = { ...item, deleteUnknown: true, deleteWasChecked: wasChecked };
    localDeletes.current.delete(item.id);
    setHeldDeletes((prev) => ({ ...prev, [item.id]: held }));
    setListItems((prev) =>
      prev.some((row) => row.id === item.id)
        ? prev.map((row) => (row.id === item.id ? held : row))
        : [...prev, held],
    );
    return held;
  };

  const reconcileDelete = async (item: Item) => {
    if (reconcilingDeletes.has(item.id)) return;
    setReconcilingDeletes((prev) => new Set(prev).add(item.id));
    try {
      const query = new URLSearchParams({ listId, userId });
      if (Number.isSafeInteger(ownerGeneration))
        query.set("generation", String(ownerGeneration));
      const response = await fetch(
        `/api/lists/items/${encodeURIComponent(item.id)}?${query.toString()}`,
        {
          cache: "no-store",
        },
      );
      const body = (await response.json().catch(() => null)) as {
        state?: unknown;
      } | null;
      if (response.ok && body?.state === "found") {
        addToast({
          type: "info",
          title: text("deleteStillPresent", { item: item.content }),
        });
        return;
      }
      if (response.ok && body?.state === "missing") {
        localDeletes.current.add(item.id);
        setHeldDeletes((prev) => {
          if (!prev[item.id]) return prev;
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setListItems((prev) => prev.filter((row) => row.id !== item.id));
        const queued = sync.stateFor(item.id);
        if (queued) void sync.discard(queued.id);
        showUndo({
          title: text("deleted", { item: item.content }),
          onUndo: () =>
            void restoreItem(item, item.deleteWasChecked ?? item.checked),
        });
        return;
      }
      addToast({
        type: "error",
        title: text("deleteCheckFailed", { item: item.content }),
        message: text("connection"),
      });
    } catch {
      addToast({
        type: "error",
        title: text("deleteCheckFailed", { item: item.content }),
        message: text("connection"),
      });
    } finally {
      setReconcilingDeletes((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  };

  // Undo over confirm (#269): the item goes at once and Undo puts it back by
  // re-creating it (same text, quantity, category, amount, unit and
  // ingredient; ticked again if it was ticked). The restored row is a new row
  // at the end of the list and no longer shows which recipe added it.
  // `wasChecked` is what the person saw when deleting, including a tick still
  // queued offline (#162), not the possibly stale server value.
  const restoreItem = async (item: Item, wasChecked: boolean) => {
    try {
      const res = await fetch("/api/lists/items/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          listId,
          content: item.content,
          quantity: item.quantity || 1,
          ...(item.category ? { category: item.category } : {}),
          ...(typeof item.amount === "number" ? { amount: item.amount } : {}),
          ...(item.unit ? { unit: item.unit } : {}),
          ...(item.ingredient_id ? { ingredient_id: item.ingredient_id } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.item)
        throw new Error(
          typeof data.error === "string" ? data.error : text("tryAgain"),
        );
      const restored: Item = {
        ...toItem(data.item),
        ingredient_name: item.ingredient_name ?? null,
        added_by: item.added_by,
      };
      // Deleting the item also deleted who it was for and when it is due.
      // Put those back on the new row; if that fails the item still returns.
      const task = savedTasks[item.id] ?? tasks?.[item.id];
      if (canSetTasks && task && (task.owner || task.due)) {
        try {
          const taskRes = await fetch("/api/lists/items/task", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              itemId: restored.id,
              ...(task.owner
                ? { owner: { kind: task.owner.kind, id: task.owner.id } }
                : {}),
              ...(task.due ? { due: task.due } : {}),
            }),
          });
          const taskBody = taskRes.ok ? await taskRes.json() : null;
          if (taskBody?.task) rememberTask(restored.id, taskBody.task);
        } catch {
          // The item is back; its owner and due date can be set again by hand.
        }
      }
      // The server assigns restored rows a new position at the list's end.
      // Refresh paged hosts rather than displaying a later-page row twice.
      if (paging) {
        router.refresh();
        addToast({
          type: "success",
          title: text("restored", { item: item.content }),
          message: text("savedPageHint"),
        });
      } else {
        setListItems((prev) => [...prev, restored]);
      }
      if (wasChecked) void sync.setChecked(restored.id, true);
    } catch (err) {
      addToast({
        type: "error",
        title: text("restoreFailed", { item: item.content }),
        message: err instanceof Error ? err.message : text("tryAgain"),
      });
    }
  };

  const handleDeleteItem = async (itemId: string) => {
    const item = listItems.find((i) => i.id === itemId);
    if (!item) return;
    const wasChecked = displayChecked(item);
    const queued = sync.stateFor(itemId);
    localDeletes.current.add(itemId);
    pendingDeletes.current.add(itemId);
    setListItems((prev) => prev.filter((i) => i.id !== itemId));
    let response: Response | null = null;
    let unknown = false;
    try {
      response = await fetch(`/api/lists/items/${encodeURIComponent(itemId)}`, {
        method: "DELETE",
      });
    } catch {
      unknown = true;
    }
    pendingDeletes.current.delete(itemId);
    if (response?.status === 404) {
      // A received 404 is authoritative: another device may have removed the
      // row already. It is not an uncertain transport outcome, so never offer
      // Undo for a row the server says is gone.
      localDeletes.current.add(itemId);
      if (queued) void sync.discard(queued.id);
      router.refresh();
      addToast({
        type: "info",
        title: text("alreadyGone", { item: item.content }),
      });
      return;
    }
    if (unknown || (response?.status ?? 0) >= 500) {
      const held = holdDeleteUnknown(item, wasChecked);
      void reconcileDelete(held);
      return;
    }
    if (!response?.ok) {
      localDeletes.current.delete(itemId);
      setListItems((prev) =>
        prev.some((i) => i.id === itemId) ? prev : [...prev, item],
      );
      addToast({
        type: "error",
        title: text("deleteFailed", { item: item.content }),
        message: text("connection"),
      });
      return;
    }
    // A tick still queued for the deleted row can never apply; drop it so it
    // does not linger as a failed change. Undo re-applies it to the new row.
    if (queued) void sync.discard(queued.id);
    showUndo({
      title: text("deleted", { item: item.content }),
      onUndo: () => void restoreItem(item, wasChecked),
    });
  };

  // Several items typed at once ("milk, eggs and 2 bread"): the same create
  // request per item, each with its own idempotency key, in order. A failure
  // stops there and leaves the items not yet added in the field.
  const addMany = async (items: SplitItem[]) => {
    addingRef.current = true;
    setLoading(true);
    setAddError(null);
    const added: Item[] = [];
    let failure: string | null = null;
    let index = 0;
    try {
      for (; index < items.length; index++) {
        const entry = items[index];
        const intent = `${entry.quantity}\u0000${entry.content}`;
        const key = addKeys.current.get(intent) ?? newIdempotencyKey();
        addKeys.current.set(intent, key);
        let res: Response;
        try {
          res = await fetch("/api/lists/items/create", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              [IDEMPOTENCY_HEADER]: key,
            },
            body: JSON.stringify({
              listId,
              content: entry.content,
              ...(entry.quantity > 1 ? { quantity: entry.quantity } : {}),
            }),
          });
        } catch {
          const offline =
            typeof navigator !== "undefined" && navigator.onLine === false;
          failure = offline
            ? text("addOffline", { item: entry.content })
            : text("addFailed", { item: entry.content });
          break;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.item) {
          const reason =
            typeof data?.error === "string" && data.error
              ? data.error
              : text("tryAgain");
          failure = text("addReason", { item: entry.content, reason });
          break;
        }
        addKeys.current.delete(intent);
        added.push(toItem(data.item));
      }
    } finally {
      addingRef.current = false;
      setLoading(false);
    }
    if (added.length > 0) {
      if (paging) router.refresh();
      else setListItems((prev) => [...prev, ...added]);
    }
    if (failure) {
      setNewItemText(items.slice(index).map(splitItemText).join("\n"));
      setAddError(
        added.length > 0
          ? `${text("addManyStopped", { done: added.length, count: items.length })} ${failure}`
          : failure,
      );
      return;
    }
    setNewItemText("");
    addToast({
      type: "success",
      title: text("addedMany", { count: added.length }),
      ...(paging ? { message: text("savedPageHint") } : {}),
    });
  };

  const handleAdd = async () => {
    const trimmed = newItemText.trim();
    if (!trimmed || addingRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setAddError(text("addOffline", { item: trimmed }));
      return;
    }
    const many = splitListItems(trimmed, locale);
    if (many) return addMany(many);
    addingRef.current = true;
    setLoading(true);
    setAddError(null);
    try {
      let res: Response;
      try {
        res = await fetch("/api/lists/items/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ listId, content: trimmed }),
        });
      } catch {
        const offline =
          typeof navigator !== "undefined" && navigator.onLine === false;
        setAddError(
          offline
            ? text("addOffline", { item: trimmed })
            : text("addFailed", { item: trimmed }),
        );
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.item) {
        const reason =
          typeof data?.error === "string" && data.error
            ? data.error
            : text("tryAgain");
        setAddError(text("addReason", { item: trimmed, reason }));
        return;
      }
      if (paging) {
        router.refresh();
        addToast({
          type: "success",
          title: text("added", { item: trimmed }),
          message: text("savedPageHint"),
        });
      } else {
        setListItems((prev) => [...prev, toItem(data.item)]);
      }
      setNewItemText("");
    } finally {
      addingRef.current = false;
      setLoading(false);
    }
  };

  // Enter adds (as before); Shift+Enter starts a new line for one item per line.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleAdd();
    }
  };
  const addPreview = isGrocery ? null : splitListItems(newItemText, locale);

  const editItem = editTarget
    ? listItems.find((item) => item.id === editTarget.id)
    : undefined;
  const currentEdit: EditableGrocery | null =
    editItem?.updated_at && !editItem.removedElsewhere
      ? {
          id: editItem.id,
          content: editItem.content,
          quantity: editItem.quantity,
          updated_at: editItem.updated_at,
        }
      : null;

  const renderRow = (item: Item, isLast: boolean) => {
    const op = sync.stateFor(item.id);
    const checked = displayChecked(item);
    const syncState =
      op?.state ?? (recentlySynced.has(item.id) ? "synced" : undefined);
    const status = syncStatusText(op, recentlySynced.has(item.id), text);
    const detail = [
      rowAmountText(item),
      item.recipe_title?.trim()
        ? text("from", { recipe: item.recipe_title.trim() })
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const checkedBy =
      checked && item.checked_by ? `✓ ${item.checked_by.name}` : undefined;
    const subtitle = item.removedElsewhere
      ? text("removed")
      : item.deleteUnknown
        ? text("deleteUnknown")
        : (status ??
          ([detail, checkedBy].filter(Boolean).join(" · ") || undefined));
    const live = !item.removedElsewhere && !item.deleteUnknown;
    // Edit, Move to section and Delete live behind one "•••" per row so the
    // item name keeps the full row width. A child's rows only tick.
    const canEditRow = Boolean(
      canEditItems && isGrocery && item.updated_at && live,
    );
    const canMoveRow = Boolean(canEditItems && storeSort && !checked && live);
    const canDeleteRow = Boolean(canDeleteItems && live);
    // Whether the row has a menu at all, decided without reading the list of
    // actions (their handlers are only for the open menu).
    const hasActions = canEditRow || canMoveRow || canDeleteRow;
    const editAction: ListItemAction = {
      key: "edit",
      label: text("edit"),
      ariaLabel: text("editLabel", { item: item.content }),
      disabled: Boolean(op),
      dialog: true,
      onSelect: () =>
        setEditTarget({
          id: item.id,
          content: item.content,
          quantity: item.quantity,
          updated_at: item.updated_at!,
        }),
    };
    const moveAction: ListItemAction = {
      key: "move",
      label: text("moveToSection"),
      ariaLabel: storeText("moveItem", { item: item.content }),
      dialog: true,
      testId: "move-section",
      onSelect: () => openMove(item),
    };
    const deleteAction: ListItemAction = {
      key: "delete",
      label: text("delete"),
      ariaLabel: text("deleteLabel", { item: item.content }),
      disabled: Boolean(op),
      danger: true,
      onSelect: () => void handleDeleteItem(item.id),
    };
    const actions: ListItemAction[] = [
      ...(canEditRow ? [editAction] : []),
      ...(canMoveRow ? [moveAction] : []),
      ...(canDeleteRow ? [deleteAction] : []),
    ];
    const menuOpen = openMenu === item.id && hasActions;
    const menuId = `list-item-actions-${item.id}`;
    const toggleDisabled =
      item.removedElsewhere || item.deleteUnknown || sync.storageBlocked;
    return (
      <SwipeRow
        key={item.id}
        swipeLeftTone="delete"
        onSwipeLeft={
          canDeleteItems && live ? () => handleDeleteItem(item.id) : undefined
        }
      >
        <div
          data-item-id={item.id}
          data-sync-state={syncState}
          data-removed-elsewhere={item.removedElsewhere || undefined}
          data-delete-state={item.deleteUnknown ? "unknown" : undefined}
          data-section={storeSort ? sectionOf(item) : undefined}
          data-testid="list-item"
        >
          <div className="flex items-stretch">
            {/* The tick comes first; tapping anywhere on the name ticks too. */}
            <button
              type="button"
              role="checkbox"
              aria-checked={checked}
              aria-disabled={toggleDisabled || undefined}
              onClick={() => {
                if (!toggleDisabled) handleToggle(item.id, !checked);
              }}
              className={cn(
                "flex min-h-[52px] min-w-0 flex-1 items-start gap-3 py-3 pl-4 text-left",
                hasActions ? "pr-1" : "pr-4",
                "active:bg-[var(--surface-fill-secondary)] transition-colors duration-200",
                "focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus)]",
              )}
            >
              <span
                aria-hidden="true"
                data-testid="list-item-tick"
                className={cn(
                  "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-all duration-200",
                  checked
                    ? "animate-check-pop border-success bg-success"
                    : "border-label-tertiary",
                )}
              >
                {checked && (
                  <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    "block text-body [overflow-wrap:break-word] [word-break:normal]",
                    checked
                      ? "text-label-tertiary line-through"
                      : "text-label-primary",
                  )}
                >
                  {item.content}
                </span>
                {subtitle && (
                  <span className="block text-footnote text-label-secondary [overflow-wrap:break-word]">
                    {subtitle}
                  </span>
                )}
              </span>
            </button>
            {hasActions && (
              <ListItemMoreButton
                ref={(node) => moreButtons.remember(item.id, node)}
                label={text("more", { item: item.content })}
                open={menuOpen}
                controls={menuId}
                onToggle={() => setOpenMenu(menuOpen ? null : item.id)}
              />
            )}
          </div>
          {menuOpen && (
            <ListItemActions
              id={menuId}
              label={text("itemActions", { item: item.content })}
              actions={actions}
              onClose={(restoreFocus) => {
                setOpenMenu(null);
                if (restoreFocus) moreButtons.focus(item.id);
              }}
            />
          )}
          {tasks &&
            !isGrocery &&
            !item.removedElsewhere &&
            !item.deleteUnknown && (
              <ListItemTaskControl
                itemId={item.id}
                itemName={item.content}
                initial={savedTasks[item.id] ?? tasks[item.id]}
                onSaved={rememberTask}
                done={displayChecked(item)}
                canEdit={canSetTasks}
                disabled={Boolean(op)}
              />
            )}
          {item.deleteUnknown && (
            <div
              role="group"
              aria-label={text("deleteRecovery", { item: item.content })}
              className={cn(
                "flex flex-wrap items-center gap-2 px-4 pb-3",
                isLast && "border-b-0",
              )}
            >
              <button
                type="button"
                onClick={() => void reconcileDelete(item)}
                disabled={reconcilingDeletes.has(item.id)}
                className="btn-tinted min-h-[44px] px-4"
              >
                {reconcilingDeletes.has(item.id)
                  ? text("checkingDelete")
                  : text("checkDelete")}
              </button>
            </div>
          )}
          {!item.deleteUnknown && op && needsAction(op) && (
            <div
              role="group"
              aria-label={text("syncOptions", { item: item.content })}
              className={cn(
                "flex flex-wrap gap-2 px-4 pb-3",
                isLast && "border-b-0",
              )}
            >
              <button
                type="button"
                onClick={() => void sync.retry(op.id)}
                className="btn-tinted min-h-[44px] px-4"
                aria-label={text("retrySync", { item: item.content })}
              >
                {text("retry")}
              </button>
              <button
                type="button"
                onClick={() => void sync.discard(op.id)}
                className="min-h-[44px] px-4 text-subhead text-label-secondary underline-offset-2 hover:underline"
                aria-label={text("discardLabel", { item: item.content })}
              >
                {text("discard")}
              </button>
            </div>
          )}
        </div>
      </SwipeRow>
    );
  };

  return (
    <div className="space-y-5 px-4">
      <SyncAnnouncer
        message={readSync.announcement}
        testId="list-change-announcement"
      />
      {version && now !== null && (
        <ReadSyncNotice
          lastSyncAt={readSync.lastSyncAt}
          now={now}
          online={readSync.online}
          what="list"
          canGoStale={readSync.failing}
          appBanner
        />
      )}
      {readSync.terminal && (
        <p role="status" className="text-subhead text-label-secondary">
          {text("accessChanged")}
        </p>
      )}
      {/* Progress header */}
      <div className="flex items-center gap-4 card-apple p-4">
        <ProgressRing progress={progress} size={56} strokeWidth={5}>
          <span className="text-body font-semibold text-label-primary leading-none">
            {done}
          </span>
        </ProgressRing>
        <div className="flex-1 min-w-0">
          <h1 className="text-body text-label-primary font-medium [overflow-wrap:anywhere]">
            {listName}
          </h1>
          <p className="text-footnote text-label-secondary mt-0.5">
            {total > 0
              ? text(partialPage ? "pageProgress" : "progress", { done, total })
              : text(partialPage ? "pageEmpty" : "noItems")}
          </p>
        </div>
        <Glyph color="lists" size="md">
          <CheckSquare className="w-5 h-5 text-white" />
        </Glyph>
      </div>

      {partialPage && (
        <p role="status" className="text-footnote text-label-secondary">
          {text("pageHint")}
        </p>
      )}

      <QueueStorageRecovery queue={sync.queue} />
      <SyncBanner
        storageBlocked={sync.storageBlocked}
        online={sync.online}
        durable={sync.durable}
        pendingCount={sync.pendingCount}
        notice={sync.notice}
        onDismiss={sync.dismissNotice}
      />

      {/* Add item field: at the top, above the sections. */}
      <PersonGroceryAdd
        userId={userId}
        listId={listId}
        allowNew={isGrocery}
        showCompatibilityNotice={false}
      />
      {!isGrocery && (
        <div className="card-apple px-4 py-3">
          <div className="flex items-center gap-3">
            <Plus className="w-5 h-5 text-label-tertiary shrink-0" />
            <textarea
              rows={Math.min(Math.max(newItemText.split("\n").length, 1), 6)}
              value={newItemText}
              onChange={(e) => setNewItemText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={text("addPlaceholder")}
              aria-label={text("addLabel")}
              aria-invalid={addError ? true : undefined}
              aria-describedby={
                [
                  addError ? "list-add-error" : null,
                  addPreview ? "list-add-preview" : null,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              disabled={loading}
              className="min-w-0 flex-1 resize-none bg-transparent py-2 text-body text-label-primary placeholder:text-label-tertiary outline-none"
            />
            {newItemText.trim() && (
              <button
                onClick={handleAdd}
                disabled={loading}
                type="button"
                className="min-h-[44px] min-w-[44px] px-2 -mr-2 text-[var(--accent)] text-subhead font-medium active:scale-95 transition-transform disabled:opacity-50"
              >
                {text("add")}
              </button>
            )}
          </div>
          {addPreview && (
            <p
              id="list-add-preview"
              role="status"
              data-testid="list-add-preview"
              className="pt-2 text-footnote text-label-secondary [overflow-wrap:break-word]"
            >
              {text("addPreview", {
                count: addPreview.length,
                items: addPreview.map(splitItemText).join(" · "),
              })}
            </p>
          )}
          {addError && (
            <p
              id="list-add-error"
              role="alert"
              className="pt-2 text-footnote text-[var(--danger-text)]"
            >
              {addError}
            </p>
          )}
        </div>
      )}
      {isGrocery && (
        <SectionSortControl
          enabled={sortBySection}
          learned={sectionSort.learned}
          canChange={sectionSort.canChange}
          pending={sortPending}
          error={sortError}
          onChange={handleSortChange}
        />
      )}

      {/* Items grouped by store section or category, then by ingredient */}
      {listItems.length > 0 ? (
        sections.map((section) => (
          <section
            key={section.key}
            aria-label={storeSort ? section.category : undefined}
            data-testid={storeSort ? "store-section" : undefined}
            data-section={storeSort ? section.key : undefined}
          >
            {showSectionHeaders && (
              <SectionHeader>{section.category}</SectionHeader>
            )}
            <InsetList>
              {section.entries.map((entry, i) => {
                const isLastEntry = i === section.entries.length - 1;
                if (entry.kind === "item")
                  return renderRow(entry.item, isLastEntry);
                return (
                  <div
                    key={`ingredient-${entry.ingredientId}`}
                    role="group"
                    aria-label={text("group", {
                      item: entry.name,
                      count: entry.items.length,
                    })}
                    data-testid="ingredient-group"
                  >
                    <p className="px-4 pt-2.5 pb-1 text-footnote font-semibold text-label-secondary break-words">
                      {entry.name} ·{" "}
                      {text("entries", { count: entry.items.length })}
                    </p>
                    {entry.items.map((item, j) =>
                      renderRow(
                        item,
                        isLastEntry && j === entry.items.length - 1,
                      ),
                    )}
                  </div>
                );
              })}
            </InsetList>
          </section>
        ))
      ) : partialPage ? (
        <p role="status" className="text-body text-label-secondary">
          {text("pageEmpty")}
        </p>
      ) : (
        <EmptyState
          icon={CheckSquare}
          glyphColor="lists"
          illustration={
            isGrocery ? ILLUSTRATIONS.groceriesClear : ILLUSTRATIONS.listsEmpty
          }
          title={text("noItems")}
          description={text("emptyHelp")}
        />
      )}

      {paging && (paging.continued || paging.nextHref) && (
        <nav aria-label={text("itemPages")} className="flex flex-wrap gap-2">
          {paging.continued && (
            <Link
              href={paging.firstHref}
              prefetch={false}
              className="btn-tinted min-h-11"
            >
              {text("firstItems")}
            </Link>
          )}
          {paging.nextHref && (
            <Link
              href={paging.nextHref}
              prefetch={false}
              className="btn-filled min-h-11"
            >
              {text("nextItems")}
            </Link>
          )}
        </nav>
      )}

      {editTarget && (
        <EditGroceryDialog
          initial={editTarget}
          current={currentEdit}
          online={sync.online}
          onClose={() => setEditTarget(null)}
          onRefresh={() => router.refresh()}
        />
      )}
      <MoveToSectionDialog
        target={moveTarget}
        pending={movePending}
        error={moveError}
        onPick={(section) => void handleMove(section)}
        onClose={() => setMoveTarget(null)}
      />
    </div>
  );
}

// -----------------------------------------------------------------------
// Store-section sorting switch (#273). The state is written out ("On"/"Off"),
// not shown by colour only; a child sees the current state without a switch.
// -----------------------------------------------------------------------

function SectionSortControl({
  enabled,
  learned,
  canChange,
  pending,
  error,
  onChange,
}: {
  enabled: boolean;
  learned: boolean;
  canChange: boolean;
  pending: boolean;
  error: string | null;
  onChange: (next: boolean) => void;
}) {
  const storeText = useStoreSectionText();
  const hint = enabled
    ? learned
      ? storeText("learned")
      : storeText("grouped")
    : storeText("added");
  return (
    <div className="card-apple px-4 py-2" data-testid="section-sort">
      {canChange ? (
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          disabled={pending}
          onClick={() => onChange(!enabled)}
          className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left disabled:opacity-60 focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)]"
        >
          <span className="text-body text-label-primary">
            {storeText("sort")}
          </span>
          <span className="inline-flex shrink-0 items-center gap-2">
            <span
              className="text-subhead text-label-secondary"
              aria-hidden="true"
            >
              {storeText(enabled ? "on" : "off")}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "relative inline-flex h-[31px] w-[51px] rounded-full transition-colors",
                enabled
                  ? "bg-[var(--success)]"
                  : "bg-[var(--surface-fill-secondary)]",
              )}
            >
              <span
                className={cn(
                  "absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow-[var(--shadow-sm)] motion-safe:transition-transform",
                  enabled ? "translate-x-[22px]" : "translate-x-[2px]",
                )}
              />
            </span>
          </span>
        </button>
      ) : (
        <p className="flex min-h-[44px] items-center text-body text-label-primary">
          {storeText(enabled ? "sortOn" : "sortOff")}
        </p>
      )}
      <p className="pb-1 text-footnote text-label-secondary">{hint}</p>
      {error && (
        <p role="alert" className="pb-1 text-footnote text-label-primary">
          {error}
        </p>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------
// Sync status (#162). Text, not colour only; failed and conflict stay
// visible until the person retries or discards. Exported for the design
// gallery (/dev/design-system, #156), which renders these states from fixtures.
// -----------------------------------------------------------------------

function needsAction(op: CheckedQueuedOperation | undefined): boolean {
  return op?.state === "failed" || op?.state === "conflict";
}

export function syncStatusText(
  op: CheckedQueuedOperation | undefined,
  recentlySynced: boolean,
  text: ListDetailText = englishListDetailText,
): string | undefined {
  if (!op) return recentlySynced ? text("synced") : undefined;
  switch (op.state) {
    case "pending":
      return text("waiting");
    case "syncing":
      return text("syncing");
    case "failed":
      if (op.lastError === "EXPIRED") return text("expired");
      if (op.lastError === "FORBIDDEN") return text("forbidden");
      return text("syncFailed");
    case "conflict":
      if (op.lastError === "QUEUE_REVIEW_REQUIRED")
        return text("recoveredReview");
      if (op.lastError === "QUEUE_OWNER_CHANGED") return text("ownerChanged");
      if (op.lastError === "QUEUE_STORAGE_UNCERTAIN")
        return text("storageUncertain");
      return op.lastError === "NOT_FOUND" ? text("missing") : text("conflict");
    default:
      return undefined;
  }
}

/** The list's own offline detail (the banner above already says offline). */
export function listOfflineDetail(
  durable: boolean,
  pendingCount: number,
  text: ListDetailText = englishListDetailText,
): string {
  const ticks = durable ? text("offlineDurable") : text("offlineVisit");
  return pendingCount > 0
    ? `${ticks} ${text("pending", { count: pendingCount })}`
    : ticks;
}

export function SyncBanner({
  storageBlocked = false,
  online,
  durable,
  pendingCount,
  notice,
  onDismiss,
}: {
  storageBlocked?: boolean;
  online: boolean;
  durable: boolean;
  pendingCount: number;
  notice: SyncNotice;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const text = useListDetailText();
  const noticeText: Record<Exclude<SyncNotice, null>, string> = {
    "compatible-client": t("groceries.compatibleClient"),
    "queue-full": text("queueFull"),
    "signed-out": text("signedOut"),
    dropped: text("dropped"),
  };
  return (
    <div role="status" aria-live="polite" className="space-y-2 empty:hidden">
      {/* The app-wide OfflineBanner says "You're offline"; this only adds what
          the list does offline (ticks queue, #162) and how many are waiting. */}
      {!online && !storageBlocked && (
        <div
          className="card-apple flex items-start gap-3 p-4"
          data-testid="list-offline-detail"
        >
          <CloudOff
            className="w-5 h-5 text-label-secondary shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p className="text-subhead text-label-primary">
            {listOfflineDetail(durable, pendingCount, text)}
          </p>
        </div>
      )}
      {!storageBlocked && !durable && pendingCount > 0 && (
        <div
          className="card-apple flex items-start gap-3 p-4"
          data-testid="not-durable-banner"
        >
          <AlertTriangle
            className="w-5 h-5 text-label-secondary shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p className="text-subhead text-label-primary">
            {text("notDurable")}
          </p>
        </div>
      )}
      {notice && (
        <div className="card-apple flex items-start justify-between gap-3 p-4">
          <p className="text-subhead text-label-primary">
            {noticeText[notice]}
          </p>
          <button
            type="button"
            onClick={onDismiss}
            className="min-h-[44px] px-3 text-subhead text-[var(--accent)]"
          >
            {text("dismiss")}
          </button>
        </div>
      )}
    </div>
  );
}
