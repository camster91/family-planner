// Two-way sync engine for Google / Microsoft calendar connections (#264).
//
// One run = refresh token if needed -> pull (incremental via cursor, full on
// first run or after 410) -> apply remote changes -> push local changes.
// Every statement is scoped by family_id and connection id. Local rows are
// matched to provider events through CalendarEventLink, whose unique keys make
// re-running a sync a no-op (no duplicate rows). See
// docs/architecture/CALENDAR_SYNC.md for the full semantics.
import {
  isProvider,
  PROVIDER_LABELS,
  type Provider,
  type ProviderConfig,
} from "./config";
import { adapterFor, oauthFor } from "./providers";
import {
  type CalendarProviderAdapter,
  type OAuthClient
} from "./types";
import { revokeProviderGrant } from "./revoke";
import {
  connectionHealth,
  type SyncHealth,
} from "./health";
export { revokeProviderGrant } from "./revoke";

export const OPPORTUNISTIC_SYNC_MS = 5 * 60 * 1000;
export const MAX_PUSH_PER_RUN = 100;
export const MAX_CONNECTIONS_PER_FAMILY = 6;
export const PUSH_MODES = ["linked", "all"] as const;
export type PushMode = (typeof PUSH_MODES)[number];
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_SKEW_MS = 60 * 1000;
/**
 * A stored cursor older than this is dropped and the window is listed in full
 * again. Graph's calendarView delta only ever reports changes inside the
 * window it was started with, and Google's sync token follows the first
 * listing too, so without this the sync window would stay frozen at the first
 * sync and events further out than 180 days from then would never arrive.
 */
export const CURSOR_MAX_AGE_MS = 7 * DAY_MS;

// Stored cursor format: "c1.<issued ms>.<provider cursor>". The prefix is
// internal; adapters only ever see the provider cursor. A value without it
// (written before this format) counts as expired: one full listing, which is
// idempotent.
const CURSOR_RE = /^c1\.(\d{1,15})\.([\s\S]+)$/;

export function packCursor(
  cursor: string | null,
  issuedAt: Date,
): string | null {
  return cursor ? `c1.${issuedAt.getTime()}.${cursor}` : null;
}

/** The provider cursor to resume from, or null when a full listing is due. */
export function usableCursor(
  stored: string | null | undefined,
  now: Date,
): string | null {
  if (!stored) return null;
  const m = CURSOR_RE.exec(stored);
  if (!m) return null;
  const age = now.getTime() - Number(m[1]);
  if (age < 0 || age > CURSOR_MAX_AGE_MS) return null;
  return m[2];
}

/**
 * When the full listing behind a stored cursor ran. Incremental pulls keep
 * this time, so the cursor still expires CURSOR_MAX_AGE_MS after the last
 * full listing and the window moves forward even on a daily-synced calendar.
 */
export function cursorIssuedAt(stored: string | null | undefined): Date | null {
  const m = stored ? CURSOR_RE.exec(stored) : null;
  return m ? new Date(Number(m[1])) : null;
}

export interface EngineDeps {
  db?: any;
  now?: Date;
  timeZone?: string;
  adapterFor?: (provider: Provider) => CalendarProviderAdapter;
  oauthFor?: (provider: Provider) => OAuthClient;
  configFor?: (provider: Provider) => ProviderConfig | null;
}

export interface SyncCounts {
  created: number;
  updated: number;
  deleted: number;
}

export interface SyncSummary {
  status: "ok" | "error" | "reauth_required" | "not_ready" | "superseded";
  pulled: SyncCounts;
  pushed: SyncCounts;
  conflicts: number;
  resynced: boolean;
  error?: string;
}

// Fixed-vocabulary, content-free messages shown to parents.

/** Client-facing shape. Never includes tokens, cursors or event content. */
export interface ConnectionDto {
  id: string;
  provider: string;
  provider_label: string;
  calendar_id: string | null;
  calendar_name: string | null;
  push_mode: string;
  status: string;
  last_synced_at: string | null;
  last_error: string | null;
  /** When sync last worked (last_synced_at counts failed attempts too). */
  last_success_at: string | null;
  /** See src/lib/calendar-sync/health.ts for the thresholds. */
  health: SyncHealth;
  conflicts_count: number;
  last_conflict_at: string | null;
  owner: { id: string; name: string };
  is_mine: boolean;
}

export const CONNECTION_DTO_SELECT = {
  id: true,
  provider: true,
  calendar_id: true,
  calendar_name: true,
  push_mode: true,
  status: true,
  last_synced_at: true,
  last_error: true,
  last_success_at: true,
  failure_count: true,
  created_at: true,
  conflicts_count: true,
  last_conflict_at: true,
  user_id: true,
  user: { select: { id: true, name: true } },
} as const;

export function toConnectionDto(
  c: any,
  viewerId: string,
  now: Date = new Date(),
): ConnectionDto {
  const iso = (d: Date | null | undefined) =>
    d ? new Date(d).toISOString() : null;
  return {
    id: c.id,
    provider: c.provider,
    provider_label: isProvider(c.provider)
      ? PROVIDER_LABELS[c.provider as Provider]
      : c.provider,
    calendar_id: c.calendar_id ?? null,
    calendar_name: c.calendar_name ?? null,
    push_mode: c.push_mode ?? "linked",
    status: c.status ?? "pending",
    last_synced_at: iso(c.last_synced_at),
    last_error: c.last_error ?? null,
    last_success_at: iso(c.last_success_at),
    health: connectionHealth(c, now),
    conflicts_count: c.conflicts_count ?? 0,
    last_conflict_at: iso(c.last_conflict_at),
    owner: { id: c.user?.id ?? c.user_id, name: c.user?.name ?? "Member" },
    is_mine: c.user_id === viewerId,
  };
}

/**
 * The connection was re-pointed (calendar change, reconnect) or removed while
 * this run was in flight. The run stops without writing anything more.
 */
export class SupersededRunError extends Error {
  constructor() {
    super("Calendar connection changed during sync");
    this.name = "SupersededRunError";
  }
}

const inFlight = new Map<string, Promise<SyncSummary | null>>();

export class ConnectionNotReadyError extends Error {
  constructor(readonly reason: "not_configured" | "reauth") {
    super(`Calendar connection not usable (${reason})`);
    this.name = "ConnectionNotReadyError";
  }
}
