/**
 * Event capture receipts on D1 (ported from the PostgreSQL
 * route.integration.test.ts, #472, retire-postgres step 3).
 *
 * Calls the real POST /api/events and GET /api/capture/receipt handlers with
 * HEREWOVEN_STORAGE=d1. No AI provider is involved in these routes.
 */
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { POST } from "@/app/api/events/route";
import { GET } from "../route";

const FAMILY = "capture-event-receipt-family", OTHER_FAMILY = "capture-event-receipt-other-family";
const PARENT = "capture-event-receipt-parent", SECOND_PARENT = "capture-event-receipt-second-parent";
const OTHER_PARENT = "capture-event-receipt-other-parent";

let sequence = 0;
const key = () => `88888888-8888-4888-8888-${String(++sequence).padStart(12, "0")}`;
const eventBody = (title: string) => ({
  title,
  start_time: "2026-11-01T06:30:00.000Z",
  end_time: "2026-11-01T07:00:00.000Z",
  event_type: "other" as const,
});

describe("event capture receipts on D1", () => {
  const d1 = useD1();
  const post = (as: string, body: unknown, idempotencyKey?: string) =>
    POST(routeRequest("/api/events", { as, body, headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }));
  const receipt = (as: string, idempotencyKey: string, action: string, requestHash: string) =>
    GET(routeRequest("/api/capture/receipt", {
      as, method: "GET",
      headers: { "Idempotency-Key": idempotencyKey, "X-Capture-Action": action, "X-Capture-Request-Hash": requestHash },
    }));
  const record = (idempotencyKey: string, hash: string, extra: Record<string, unknown>) =>
    d1.insert("IdempotencyRecord", {
      id: `rec-${idempotencyKey}`, scope: `user:${PARENT}`, key: idempotencyKey, family_id: FAMILY, user_id: PARENT,
      action: "event.create", request_hash: hash, created_at: new Date(), ...extra,
    });

  beforeEach(() => {
    d1.seed.household({ id: FAMILY, members: [{ id: PARENT, role: "parent" }, { id: SECOND_PARENT, role: "parent" }] });
    d1.seed.household({ id: OTHER_FAMILY, members: [{ id: OTHER_PARENT, role: "parent" }] });
  });

  it("reports real event present and removed receipt states", async () => {
    const body = eventBody("Receipt event");
    const k = key();
    const hash = hashIdempotentRequest("event.create", body);
    const created = await post(PARENT, body, k);
    expect(created.status).toBe(200);
    const eventId = (await created.json()).event.id as string;
    const present = await receipt(PARENT, k, "event.create", hash);
    expect(present.status).toBe(200);
    expect(await present.json()).toEqual({ state: "committed", current: "present" });
    expect(present.headers.get("Cache-Control")).toBe("private, no-store");
    d1.run('DELETE FROM "Event" WHERE id = ?', eventId);
    expect(await (await receipt(PARENT, k, "event.create", hash)).json()).toEqual({ state: "committed", current: "removed" });
  });

  it("reports pending, expired and opaque committed states without receipt data", async () => {
    const pendingKey = key(), pendingHash = hashIdempotentRequest("event.create", eventBody("Pending event"));
    record(pendingKey, pendingHash, { response_status: null, expires_at: new Date(Date.now() + 60_000) });
    expect(await (await receipt(PARENT, pendingKey, "event.create", pendingHash)).json()).toEqual({ state: "pending" });

    const expiredKey = key(), expiredHash = hashIdempotentRequest("event.create", eventBody("Expired event"));
    record(expiredKey, expiredHash, {
      response_status: 200, response_body: { success: true, event: { id: "expired-event" } }, expires_at: new Date(Date.now() - 1),
    });
    expect(await (await receipt(PARENT, expiredKey, "event.create", expiredHash)).json()).toEqual({ state: "expired" });

    const opaqueKey = key(), opaqueHash = hashIdempotentRequest("event.create", eventBody("Opaque event"));
    record(opaqueKey, opaqueHash, {
      response_status: 200, response_body: { success: true, private: "must-not-leak" }, expires_at: new Date(Date.now() + 60_000),
    });
    const opaque = await (await receipt(PARENT, opaqueKey, "event.create", opaqueHash)).json();
    expect(opaque).toEqual({ state: "committed", current: "unknown" });
    expect(JSON.stringify(opaque)).not.toContain("must-not-leak");
  });

  it("rejects action/hash conflicts and keeps an in-progress POST retryable", async () => {
    const body = eventBody("Conflicting receipt event");
    const k = key();
    const hash = hashIdempotentRequest("event.create", body);
    expect((await post(PARENT, body, k)).status).toBe(200);
    for (const [action, h] of [["event.create", "b".repeat(64)], ["capture.grocery.add", hash]]) {
      const res = await receipt(PARENT, k, action, h);
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("CAPTURE_RECEIPT_CONFLICT");
    }
    const inProgressKey = key(), inProgressBody = eventBody("In progress event");
    record(inProgressKey, hashIdempotentRequest("event.create", inProgressBody), {
      response_status: null, expires_at: new Date(Date.now() + 60_000),
    });
    const inProgress = await post(PARENT, inProgressBody, inProgressKey);
    expect(inProgress.status).toBe(409);
    expect((await inProgress.json()).error.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    expect(d1.count("Event", "family_id = ?", FAMILY)).toBe(1);
  });

  it("does not confirm a receipt to another user or household", async () => {
    const body = eventBody("Private receipt event");
    const k = key();
    const hash = hashIdempotentRequest("event.create", body);
    expect((await post(PARENT, body, k)).status).toBe(200);
    expect(await (await receipt(SECOND_PARENT, k, "event.create", hash)).json()).toEqual({ state: "absent" });
    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', OTHER_FAMILY, PARENT);
    expect(await (await receipt(PARENT, k, "event.create", hash)).json()).toEqual({ state: "absent" });
    expect(d1.count("Event", "family_id = ?", OTHER_FAMILY)).toBe(0);
  });

  it("preserves legacy no-key event writes as distinct deliberate creates", async () => {
    const body = eventBody("Legacy event");
    const first = await post(PARENT, body);
    const second = await post(PARENT, body);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.headers.get("Idempotency-Replayed")).toBeNull();
    expect(second.headers.get("Idempotency-Replayed")).toBeNull();
    expect(d1.count("Event", "family_id = ? AND title = ?", FAMILY, body.title)).toBe(2);
    expect(d1.count("Activity", "family_id = ? AND type = ?", FAMILY, "event_created")).toBe(2);
  });
});
