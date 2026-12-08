// Test-only seed for calendar subscriptions on the D1 harness: rows go into
// the open harness database (`useD1()` in the test file, `activeD1()` here).
// The two households (family-A with parent-a, family-B with parent-b) must be
// seeded first. Not a test file.

import { activeD1 } from "@/__tests__/helpers/d1-harness";
import {
  FAMILY_A,
  FAMILY_B,
  FOREIGN,
} from "@/__tests__/helpers/two-household";
import { encryptSecret } from "@/lib/secret-box";

export const SECRET_URL_A =
  "https://cal.example.com/calendar/private-SECRETA/basic.ics";
export const SECRET_URL_B =
  "https://cal.example.com/calendar/private-SECRETB/basic.ics";

const T0 = new Date("2026-09-01T00:00:00Z");

/** Add one subscription per family, plus one imported event for family B. */
export function seedSubscriptions() {
  const d1 = activeD1();
  d1.insert("CalendarSubscription", [
    {
      id: "sub-a",
      family_id: FAMILY_A,
      name: "School",
      url_enc: encryptSecret(SECRET_URL_A),
      color: "#2563eb",
      last_status: "pending",
      created_by: "parent-a",
      created_at: T0,
      updated_at: T0,
    },
    {
      id: "sub-b",
      family_id: FAMILY_B,
      name: `${FOREIGN} league`,
      url_enc: encryptSecret(SECRET_URL_B),
      color: null,
      last_status: "pending",
      created_by: "parent-b",
      created_at: T0,
      updated_at: T0,
    },
  ]);
  const start = new Date(Date.now() + 86400000);
  d1.insert("Event", {
    id: "event-imported-b",
    family_id: FAMILY_B,
    title: `${FOREIGN} game`,
    start_time: start,
    end_time: new Date(Date.now() + 90000000),
    event_type: "other",
    created_by: "parent-b",
    is_task: false,
    created_at: T0,
    source_subscription_id: "sub-b",
    source_uid: "game-1",
    source_occurrence_start: start,
  });
}

/** Add an imported event for family A (sub-a). */
export function seedImportedEventA(id = "event-imported-a") {
  const start = new Date(Date.now() + 2 * 86400000);
  activeD1().insert("Event", {
    id,
    family_id: FAMILY_A,
    title: "Imported assembly",
    start_time: start,
    end_time: new Date(start.getTime() + 3600000),
    event_type: "other",
    created_by: "parent-a",
    is_task: false,
    created_at: T0,
    source_subscription_id: "sub-a",
    source_uid: "assembly-1",
    source_occurrence_start: start,
  });
}

/**
 * No-op kept for callers written against the fake Prisma, which had no
 * createMany. On D1 the real (subscription, uid, occurrence) unique index
 * applies.
 */
export function installCreateMany() {}

export function ics(...events: string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    ...events,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

export function icsResponse(
  body: string,
  headers: Record<string, string> = {},
) {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/calendar", ...headers },
  });
}
