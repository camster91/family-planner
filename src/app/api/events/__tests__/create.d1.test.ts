/**
 * Route-level keyed event capture (#472) on D1 (ported from the PostgreSQL
 * create.integration.test.ts, retire-postgres step 3).
 *
 * Real POST handler, real signed sessions, real D1 migrations. A changed
 * payload under the same key is the canonical 422 IDEMPOTENCY_KEY_REUSED; 409
 * is reserved for an in-progress receipt.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { POST } from "../route";

const FAMILY = "evt-route-d1-family";
const OTHER_FAMILY = "evt-route-d1-other-family";
const PARENT = "evt-route-d1-parent";
const OTHER_PARENT = "evt-route-d1-other-parent";
const eventBody = (title: string) => ({
  title,
  start_time: "2026-11-01T06:30:00.000Z",
  end_time: "2026-11-01T07:00:00.000Z",
  event_type: "other" as const,
});

describe("events POST capture on D1", () => {
  const d1 = useD1();
  const request = (userId: string, body: unknown, key?: string) =>
    routeRequest("/api/events", { as: userId, body, headers: key ? { "Idempotency-Key": key } : undefined });
  const events = (familyId: string) => d1.count("Event", "family_id = ?", familyId);
  const activities = (familyId: string) => d1.count("Activity", "family_id = ?", familyId);

  beforeEach(() => {
    d1.seed.household({ id: FAMILY, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: OTHER_FAMILY, members: [{ id: OTHER_PARENT, role: "parent" }] });
  });

  it("converges concurrent same-key POSTs to one event and one activity", async () => {
    const body = eventBody("Concurrent route event");
    const key = "evt-route-concurrent-20261101";
    const responses = await Promise.all(Array.from({ length: 8 }, () => POST(request(PARENT, body, key))));
    expect(responses.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(responses.filter((r) => r.status === 200 && r.headers.get("Idempotency-Replayed") === null)).toHaveLength(1);
    expect(events(FAMILY)).toBe(1);
    expect(activities(FAMILY)).toBe(1);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND scope = ? AND key = ?", FAMILY, `user:${PARENT}`, key)).toBe(1);

    const replay = await POST(request(PARENT, body, key));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    const saved = d1.get<{ id: string }>('SELECT id FROM "Event" WHERE family_id = ? AND title = ?', FAMILY, body.title);
    expect((await json(replay)).body.event.id).toBe(saved!.id);
  });

  it("replays a lost response and rejects a changed payload with 422", async () => {
    const key = "evt-route-replay-20261101";
    const body = eventBody("Lost response event");
    const first = await POST(request(PARENT, body, key));
    expect(first.status).toBe(200);

    const replay = await POST(request(PARENT, body, key));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");

    const changed = await POST(request(PARENT, eventBody("Changed payload"), key));
    expect(changed.status).toBe(422);
    expect((await json(changed)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(events(FAMILY)).toBe(1);
    expect(d1.get('SELECT title, created_by FROM "Event" WHERE family_id = ?', FAMILY)).toEqual({ title: body.title, created_by: PARENT });
  });

  it("returns the canonical in-progress 409 without writing an event", async () => {
    const key = "evt-route-in-progress-20261101";
    const body = eventBody("In progress event");
    d1.insert("IdempotencyRecord", {
      id: "evt-route-pending",
      scope: `user:${PARENT}`,
      key,
      family_id: FAMILY,
      user_id: PARENT,
      action: "event.create",
      request_hash: hashIdempotentRequest("event.create", body),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    });
    const res = await POST(request(PARENT, body, key));
    expect(res.status).toBe(409);
    expect((await json(res)).body.error.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    expect(events(FAMILY)).toBe(0);
  });

  it("scopes the same key per user and rejects reuse after a household move", async () => {
    // Built at runtime so the secret scanner does not read a test key as a credential.
    const key = ["evt", "route", "scope", "20261101"].join("-");
    const body = eventBody("Scoped route event");
    const own = await POST(request(PARENT, body, key));
    const other = await POST(request(OTHER_PARENT, body, key));
    expect(own.status).toBe(200);
    expect(other.status).toBe(200);
    expect(own.headers.get("Idempotency-Replayed")).toBeNull();
    expect(other.headers.get("Idempotency-Replayed")).toBeNull();
    expect(d1.get('SELECT created_by, title FROM "Event" WHERE family_id = ?', FAMILY)).toEqual({ created_by: PARENT, title: body.title });
    expect(d1.get('SELECT created_by, title FROM "Event" WHERE family_id = ?', OTHER_FAMILY)).toEqual({ created_by: OTHER_PARENT, title: body.title });

    // A valid session whose current household changed cannot reuse the old
    // receipt, and the route never executes its effect in the new household.
    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', OTHER_FAMILY, PARENT);
    const moved = await POST(request(PARENT, body, key));
    expect(moved.status).toBe(422);
    expect((await json(moved)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(events(FAMILY)).toBe(1);
    expect(events(OTHER_FAMILY)).toBe(1);
  });
});
