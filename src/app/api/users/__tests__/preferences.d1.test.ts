/**
 * Notification preferences on D1 (#286, PR101 D-5; ported from the PostgreSQL
 * preferences.integration.test.ts, retire-postgres step 3).
 *
 * The D1 columns default to on for a row written without them (an "old"
 * row), PATCH persists through the real D1 path and idempotency table, and
 * the one delivery helper creates nothing for a muted category.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { deliverNotification } from "@/lib/notification-delivery";
import { GET, PATCH } from "../preferences/route";

const FAM = "prefint-family";
const FAM2 = "prefint-family-2";
const PARENT = "prefint-parent";
const TEEN = "prefint-teen";
const OTHER = "prefint-other";
const ALL_ON = { chores: true, events: true, messages: true };
const QUIET_OFF = { enabled: false, start: "22:00", end: "07:00", timeZone: null };
const SUMMARY_OFF = { enabled: false, timeZone: null };

describe("notification preferences on D1", () => {
  const d1 = useD1();

  const request = (as: string, method: "GET" | "PATCH", body?: unknown, headers: Record<string, string> = {}) =>
    routeRequest("/api/users/preferences", { as, method, body, headers });

  const columns = (id: string) => {
    const u = d1.get<{ notify_chores: number; notify_events: number; notify_messages: number }>(
      'SELECT notify_chores, notify_events, notify_messages FROM "User" WHERE id = ?',
      id,
    )!;
    return { chores: u.notify_chores === 1, events: u.notify_events === 1, messages: u.notify_messages === 1 };
  };

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  beforeEach(() => {
    // Seeded the way a row from before #286 looks: the INSERT names none of
    // the notify_*/quiet_hours_* columns, so only the column DEFAULT fills them.
    d1.seed.household({ id: FAM, name: "Prefs home", members: [{ id: PARENT, role: "parent", name: "Pat" }, { id: TEEN, role: "teen", name: "Tay" }] });
    d1.seed.household({ id: FAM2, name: "Prefs other", members: [{ id: OTHER, role: "parent", name: "Oli" }] });
  });

  // Folded in from the fake-Prisma preferences.test.ts.
  it("401 without a session, reading and writing nothing", async () => {
    const before = snapshotRows(d1);
    expect((await GET(routeRequest("/api/users/preferences"))).status).toBe(401);
    expect((await PATCH(routeRequest("/api/users/preferences", { method: "PATCH", body: { chores: false } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("an old row, written without the columns, reads as all on", async () => {
    for (const id of [PARENT, TEEN, OTHER]) expect(columns(id)).toEqual(ALL_ON);
    const res = await GET(request(TEEN, "GET"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await json(res)).body).toEqual({ quietHours: QUIET_OFF, morningSummary: SUMMARY_OFF, preferences: ALL_ON });
  });

  it("PATCH persists the caller's own switches and nobody else's", async () => {
    const res = await PATCH(request(TEEN, "PATCH", { chores: false, messages: false }));
    expect(res.status).toBe(200);
    expect((await json(res)).body).toEqual({ quietHours: QUIET_OFF, morningSummary: SUMMARY_OFF, preferences: { chores: false, events: true, messages: false } });
    expect(columns(TEEN)).toEqual({ chores: false, events: true, messages: false });
    expect(columns(PARENT)).toEqual(ALL_ON);
    expect(columns(OTHER)).toEqual(ALL_ON);

    const read = await GET(request(TEEN, "GET"));
    expect((await json(read)).body).toEqual({ quietHours: QUIET_OFF, morningSummary: SUMMARY_OFF, preferences: { chores: false, events: true, messages: false } });
  });

  it("an unknown key is refused before anything is written", async () => {
    const res = await PATCH(request(PARENT, "PATCH", { userId: TEEN, chores: false }));
    expect(res.status).toBe(400);
    expect(columns(TEEN)).toEqual(ALL_ON);
    expect(columns(PARENT)).toEqual(ALL_ON);
  });

  it("Idempotency-Key replays from the real idempotency table", async () => {
    const key = { "Idempotency-Key": "prefint-key-000000001" };
    const first = await PATCH(request(PARENT, "PATCH", { events: false }, key));
    expect(first.status).toBe(200);
    // Someone changes it back in between; a replay must not re-apply the old body.
    d1.run('UPDATE "User" SET notify_events = 1 WHERE id = ?', PARENT);
    const replay = await PATCH(request(PARENT, "PATCH", { events: false }, key));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(columns(PARENT)).toEqual(ALL_ON);
    const record = d1.get("SELECT family_id, action, response_status FROM \"IdempotencyRecord\" WHERE scope = ? AND key = ?", `user:${PARENT}`, key["Idempotency-Key"]);
    expect(record).toMatchObject({ family_id: FAM, action: "user.notification-preferences.update", response_status: 200 });
  });

  it("the delivery helper creates nothing for a muted category and a row otherwise", async () => {
    expect((await PATCH(request(TEEN, "PATCH", { chores: false, messages: false }))).status).toBe(200);
    const muted = await deliverNotification({ userId: TEEN, title: "t", message: "m", type: "reward" });
    expect(muted.delivered).toBe(false);
    const on = await deliverNotification({ userId: TEEN, title: "t", message: "m", type: "event" });
    expect(on.delivered).toBe(true);
    const always = await deliverNotification({ userId: TEEN, title: "t", message: "m", type: "system" });
    expect(always.delivered).toBe(true);
    const rows = d1.all<{ type: string }>('SELECT type FROM "Notification" WHERE user_id = ?', TEEN);
    expect(rows.map((r) => r.type).sort()).toEqual(["event", "system"]);
  });

  it("quiet hours (#141, O-32): an old row reads as off; PATCH persists; delivery stores the row and marks it quiet", async () => {
    expect(
      d1.get('SELECT quiet_hours_enabled, quiet_hours_start, quiet_hours_end, quiet_hours_time_zone FROM "User" WHERE id = ?', OTHER),
    ).toEqual({ quiet_hours_enabled: 0, quiet_hours_start: "22:00", quiet_hours_end: "07:00", quiet_hours_time_zone: null });

    const night = { enabled: true, start: "22:00", end: "07:00", timeZone: "America/Toronto" };
    const res = await PATCH(request(OTHER, "PATCH", { quietHours: night }));
    expect(res.status).toBe(200);
    expect((await json(res)).body.quietHours).toEqual(night);
    const read = await GET(request(OTHER, "GET"));
    expect((await json(read)).body).toEqual({ preferences: ALL_ON, quietHours: night, morningSummary: SUMMARY_OFF });

    // 23:30 in Toronto (summer).
    const result = await deliverNotification({ userId: OTHER, title: "Late", message: "m", type: "event" }, new Date("2026-06-02T03:30:00Z"));
    expect(result.delivered).toBe(true);
    expect(result.delivered && result.quiet).toBe(true);
    expect(d1.count("Notification", "user_id = ?", OTHER)).toBe(1);
    // The other household's members are untouched.
    expect(d1.get('SELECT quiet_hours_enabled FROM "User" WHERE id = ?', PARENT)).toEqual({ quiet_hours_enabled: 0 });
  });
});
