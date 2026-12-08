import { type InventoryRow } from "@/lib/inventory";

export const ADJUSTMENT_KINDS = ["consume", "discard"] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

export const ADJUSTMENT_SELECT = {
  id: true,
  item_id: true,
  kind: true,
  amount_delta: true,
  amount_before: true,
  amount_after: true,
  status_before: true,
  status_after: true,
  actor_id: true,
  item_version: true,
  created_at: true,
  undone_at: true,
} as const;

export interface AdjustmentRow {
  id: string;
  item_id: string;
  kind: string;
  amount_delta: number | null;
  amount_before: number | null;
  amount_after: number | null;
  status_before: string;
  status_after: string;
  actor_id: string | null;
  item_version: Date | string;
  created_at: Date | string;
  undone_at: Date | string | null;
}

/** Adjustment as the API returns it. Never `family_id` or `request_id`. */
export interface AdjustmentDto {
  id: string;
  item_id: string;
  kind: AdjustmentKind;
  amount_delta: number | null;
  amount_before: number | null;
  amount_after: number | null;
  status_before: string;
  status_after: string;
  actor_id: string | null;
  created_at: string;
  undone_at: string | null;
}

const iso = (v: Date | string | null | undefined): string | null =>
  v ? (typeof v === "string" ? v : v.toISOString()) : null;

export function toAdjustmentDto(row: AdjustmentRow): AdjustmentDto {
  return {
    id: row.id,
    item_id: row.item_id,
    kind: row.kind === "discard" ? "discard" : "consume",
    amount_delta: row.amount_delta ?? null,
    amount_before: row.amount_before ?? null,
    amount_after: row.amount_after ?? null,
    status_before: row.status_before,
    status_after: row.status_after,
    actor_id: row.actor_id ?? null,
    created_at: iso(row.created_at) ?? "",
    undone_at: iso(row.undone_at),
  };
}

/**
 * Whether Undo of `adjustment` would succeed now: it is not undone, and the
 * item is still exactly as that change left it (same status and version, so
 * no later change, edit or undo happened). The same test the undo route's
 * compare-and-set makes, so the page shows Undo only where it will work.
 */
export function isUndoable(
  adjustment: Pick<
    AdjustmentRow,
    "undone_at" | "status_after" | "item_version"
  >,
  item: { status: string; updated_at: Date | string } | null | undefined,
): boolean {
  if (!item || adjustment.undone_at) return false;
  return (
    item.status === adjustment.status_after &&
    new Date(item.updated_at).getTime() ===
      new Date(adjustment.item_version).getTime()
  );
}

export type AdjustFailure =
  /** No such item in this household (foreign ids look the same). */
  | "NOT_FOUND"
  /** The item is already used up or thrown away. */
  | "FINISHED"
  /** A partial amount was sent for an item that has no amount. */
  | "NO_AMOUNT"
  /** Something changed the item while this ran; retry. */
  | "CONFLICT"
  | "INVALID_AMOUNT";

export type UndoFailure =
  | "NOT_FOUND"
  /** The item changed after the adjustment (edited, used again, …). */
  | "UNDO_CONFLICT";

export type AdjustResult =
  | {
      ok: true;
      item: InventoryRow;
      adjustment: AdjustmentRow;
      replayed: boolean;
    }
  | { ok: false; reason: AdjustFailure };

export type UndoResult =
  | {
      ok: true;
      item: InventoryRow;
      adjustment: AdjustmentRow;
      alreadyUndone: boolean;
    }
  | { ok: false; reason: UndoFailure };

export class InventoryChangeConflict extends Error {}

/**
 * The item's next `updated_at`: now, but always later than the previous
 * value, so the compare-and-set on `updated_at` that Undo relies on can never
 * be fooled by two changes in the same millisecond.
 */
export function nextItemVersion(
  previous: Date | string | null | undefined,
  now: Date = new Date(),
): Date {
  const prev = previous ? new Date(previous).getTime() : 0;
  return new Date(Math.max(now.getTime(), prev + 1));
}

export type InventoryAdjustInput = {
  familyId: string;
  itemId: string;
  actorId: string;
  kind: AdjustmentKind;
  amount?: number | null;
  requestId: string | null;
  now?: Date;
  /** New reviewed clients bind the exact item version/units they saw. */
  expectedVersion?: string;
};
export type InventoryUndoInput = {
  familyId: string;
  adjustmentId: string;
  actorId: string;
  now?: Date;
};
