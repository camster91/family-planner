import { runOwnedForeground } from "@/lib/owned-request-http";
import { readBoundedJsonResponse } from "@/lib/bounded-json-response";
import { type AssistantEvidence } from "@/lib/assistant-reference-contract";
import { assistantDestination, type AssistantAction } from "@/lib/assistant-actions";
import { AssistantActionError, type AssistantActionErrorCode } from "../action-client";
import { type AssistantMessage, type VoiceErrorCode } from "@/i18n/assistant";


// Pure helpers and shared types for the Assistant panel.

export type Message = {
  role: "user" | "assistant";
  content: string;
  evidence?: AssistantEvidence[];
};
export type ChatRequest = {
  messages: Message[];
  inputText: string;
  localNow: string;
  timeZone: string;
  includeToday: boolean;
};
export type TodayFreshness = {
  generatedAt: number;
  expiresAt: number;
  leaseStartedAt: number;
  leaseExpiresAt: number;
};
export type Report = {
  id: string;
  kind: string;
  title: string;
  status: string;
  created_at: string;
};
export function reportRows(value: unknown): Report[] | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("reports" in value) ||
    !Array.isArray(value.reports) ||
    value.reports.length > 25
  )
    return null;
  const rows: Report[] = [];
  for (const row of value.reports) {
    if (
      !row ||
      typeof row !== "object" ||
      !["id", "kind", "title", "status", "created_at"].every(
        (key) => typeof row[key] === "string",
      ) ||
      !row.id.trim() ||
      !Number.isFinite(Date.parse(row.created_at))
    )
      return null;
    rows.push({
      id: row.id,
      kind: row.kind,
      title: row.title,
      status: row.status,
      created_at: row.created_at,
    });
  }
  return new Set(rows.map((row) => row.id)).size === rows.length ? rows : null;
}
/** Provider work already has a30-second limit; leave room for server admission.
 * This bounds the caller, never proves that a timed-out provider call was free. */
export async function readAssistantChat(init: RequestInit) {
  return runOwnedForeground(
    async (signal) => {
      let response: Response;
      try {
        response = await fetch("/api/assistant", {
          ...init,
          signal,
          cache: "no-store",
        });
      } catch {
        return { kind: "network" as const };
      }
      try {
        const body = await readBoundedJsonResponse(
          response,
          signal,
          256 * 1024,
        );
        return { kind: "reply" as const, response, body };
      } catch {
        return { kind: "unreadable" as const, response };
      }
    },
    { timeoutMs: 45_000 },
  );
}
export const target =
  "min-h-[44px] rounded-full px-4 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)] disabled:opacity-50";
export const ASSISTANT_TODAY_PROTOCOL = "herewoven.assistant-today.v1";
export const ASSISTANT_TODAY_MAX_TTL_MS = 60_000;

export type AssistantError =
  | { kind: "chat"; key: AssistantMessage }
  | { kind: "copy"; key: AssistantMessage }
  | { kind: "action"; key: AssistantActionErrorCode }
  | { kind: "voice"; key: VoiceErrorCode }
  | { kind: "raw"; message: string };

export type ActionRecovery = {
  error: AssistantError;
  href: string;
};

export class AssistantCopyError extends Error {
  readonly key: AssistantMessage;

  constructor(key: AssistantMessage) {
    super(key);
    this.name = "AssistantCopyError";
    this.key = key;
  }
}

export function toAssistantError(
  error: unknown,
  fallback: AssistantMessage,
): AssistantError {
  if (error instanceof AssistantActionError)
    return { kind: "action", key: error.code };
  if (error instanceof AssistantCopyError)
    return { kind: "copy", key: error.key };
  if (error instanceof Error) return { kind: "raw", message: error.message };
  return { kind: "copy", key: fallback };
}

export function toChatError(
  error: unknown,
  fallback: AssistantMessage,
): Extract<AssistantError, { kind: "chat" }> {
  if (error instanceof AssistantCopyError)
    return { kind: "chat", key: error.key };
  return { kind: "chat", key: fallback };
}

export function isChatErrorBody(
  value: unknown,
): value is { code?: unknown; error?: unknown } {
  return typeof value === "object" && value !== null;
}

export function actionRecoveryPath(action: AssistantAction): string {
  if (action.kind === "open") return assistantDestination(action.destination);
  if (action.kind === "event_create" || action.kind === "event_delete")
    return "/dashboard/calendar";
  if (action.kind === "chore_create" || action.kind === "chore_delete")
    return "/dashboard/chores";
  if (action.kind === "note_create") return "/dashboard/notes";
  if (action.kind === "grocery_add") return "/dashboard/lists/groceries";
  return "/dashboard/lists";
}

export function actionRecoveryMessage(path: string): AssistantMessage {
  if (path === "/dashboard/calendar") return "checkCalendar";
  if (path === "/dashboard/chores") return "checkChores";
  if (path === "/dashboard/notes") return "checkNotes";
  if (path === "/dashboard/lists/groceries") return "checkGroceries";
  return path === "/dashboard/lists" ? "checkLists" : "checkHelp";
}

export function parseIsoHeader(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value)
    return null;
  return parsed;
}

export function readTodayFreshness(
  headers: Headers | undefined,
  leaseStartedAt: number | null,
  responseAt: number | null,
  isVisible: boolean,
): TodayFreshness | null {
  if (
    !headers ||
    leaseStartedAt === null ||
    responseAt === null ||
    !isVisible ||
    responseAt < leaseStartedAt
  )
    return null;
  const protocol = headers.get("X-Assistant-Today-Protocol");
  if (protocol !== ASSISTANT_TODAY_PROTOCOL) return null;
  const generatedAt = parseIsoHeader(
      headers.get("X-Assistant-Today-Generated-At"),
    ),
    expiresAt = parseIsoHeader(headers.get("X-Assistant-Today-Expires-At"));
  if (generatedAt === null || expiresAt === null) return null;
  const ttl = expiresAt - generatedAt;
  if (ttl <= 0 || ttl > ASSISTANT_TODAY_MAX_TTL_MS) return null;
  const leaseExpiresAt = leaseStartedAt + ttl;
  if (responseAt >= leaseExpiresAt) return null;
  return {
    generatedAt,
    expiresAt,
    leaseStartedAt,
    leaseExpiresAt,
  };
}
