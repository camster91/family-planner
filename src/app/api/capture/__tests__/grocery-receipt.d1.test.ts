/**
 * Capture grocery writer and state-only receipt lookup on D1 (ported from the
 * PostgreSQL grocery-receipt.integration.test.ts, #472, retire-postgres step 3).
 *
 * Real POST /api/capture/grocery and GET /api/capture/receipt with
 * HEREWOVEN_STORAGE=d1; the lists feature is enabled on the seeded household
 * rather than mocking the feature gate. No AI provider is involved.
 *
 * The rollback case used a Prisma proxy that failed the receipt completion
 * update inside withIdempotency. On D1 the list, item and receipt are one
 * batch, so the failure is injected with a SQLite trigger on the receipt
 * insert and the route is retried with the same key. Concurrency is 4 (8 in
 * Postgres) to keep the in-memory run short.
 */
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { POST } from "../grocery/route";
import { GET } from "../receipt/route";

const FAMILY = "capint-family", OTHER_FAMILY = "capint-other-family";
const PARENT = "capint-parent", OTHER_PARENT = "capint-other-parent";
const captureAction = "capture.grocery.add";
let sequence = 0;
const key = () => `99999999-9999-4999-8999-${String(++sequence).padStart(12, "0")}`;
const captureBody = (content: string) => ({ content, quantity: 1 });

describe("capture grocery and receipt on D1", () => {
  const d1 = useD1();
  const post = (as: string, body: unknown, idempotencyKey: string) =>
    POST(routeRequest("/api/capture/grocery", { as, body, headers: { "Idempotency-Key": idempotencyKey } }));
  const receipt = (as: string, idempotencyKey: string, action: string, requestHash: string) =>
    GET(routeRequest("/api/capture/receipt", {
      as, method: "GET",
      headers: { "Idempotency-Key": idempotencyKey, "X-Capture-Action": action, "X-Capture-Request-Hash": requestHash },
    }));
  const items = (where = "1=1", ...args: unknown[]) =>
    d1.count("ListItem", `list_id IN (SELECT id FROM "List" WHERE family_id = '${FAMILY}') AND ${where}`, ...(args as never[]));

  beforeEach(() => {
    d1.seed.household({ id: FAMILY, features: { lists: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: OTHER_FAMILY, features: { lists: true }, members: [{ id: OTHER_PARENT, role: "parent" }] });
  });

  it("runs one actual default-list add under concurrent same-key replay", async () => {
    const body = captureBody("Concurrent milk");
    const k = key();
    const responses = await Promise.all(Array.from({ length: 4 }, () => post(PARENT, body, k)));
    expect(responses.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(responses.filter((r) => r.status === 200 && r.headers.get("Idempotency-Replayed") === null)).toHaveLength(1);
    expect(d1.count("List", "family_id = ?", FAMILY)).toBe(1);
    expect(items("content = ?", "Concurrent milk")).toBe(1);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND key = ?", FAMILY, k)).toBe(1);
    const replay = await post(PARENT, body, k);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    const replayBody = await replay.json();
    const record = d1.get<{ id: string; action: string; response_status: number }>(
      'SELECT id, action, response_status FROM "IdempotencyRecord" WHERE family_id = ? AND key = ?', FAMILY, k)!;
    const item = d1.get<{ id: string; source_request_id: string }>(
      'SELECT id, source_request_id FROM "ListItem" WHERE content = ?', "Concurrent milk")!;
    expect(record.action).toBe(captureAction);
    expect(record.response_status).toBe(200);
    expect(item.source_request_id).toBe(record.id);
    expect(replayBody.item.id).toBe(item.id);
  });

  it("keeps the established 422 conflict when a capture key receives changed content", async () => {
    const k = key();
    expect((await post(PARENT, captureBody("Milk"), k)).status).toBe(200);
    const changed = await post(PARENT, captureBody("Eggs"), k);
    expect(changed.status).toBe(422);
    expect((await changed.json()).error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(items()).toBe(1);
    expect(items("content = ?", "Eggs")).toBe(0);
  });

  it("rolls back a newly resolved list and item when receipt storage fails", async () => {
    const body = captureBody("Rollback milk");
    const k = key();
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'completion write failed'); END`);
    expect((await post(PARENT, body, k)).status).toBeGreaterThanOrEqual(500);
    expect(d1.count("List", "family_id = ?", FAMILY)).toBe(0);
    expect(items()).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND key = ?", FAMILY, k)).toBe(0);
    d1.sql.exec("DROP TRIGGER fail_receipt");
    expect((await post(PARENT, body, k)).status).toBe(200);
    expect(d1.count("List", "family_id = ?", FAMILY)).toBe(1);
    expect(items()).toBe(1);
  });

  it("returns real grocery receipt state without exposing content across family boundaries", async () => {
    const body = captureBody("Receipt milk");
    const k = key();
    const hash = hashIdempotentRequest(captureAction, body);
    const added = await post(PARENT, body, k);
    expect(added.status).toBe(200);
    const addedBody = await added.json();
    const present = await receipt(PARENT, k, captureAction, hash);
    expect(present.status).toBe(200);
    expect(await present.json()).toEqual({ state: "committed", current: "present" });
    expect(present.headers.get("Cache-Control")).toBe("private, no-store");
    d1.run('DELETE FROM "ListItem" WHERE id = ?', addedBody.item.id);
    const removed = await (await receipt(PARENT, k, captureAction, hash)).json();
    expect(removed).toEqual({ state: "committed", current: "removed" });
    expect(JSON.stringify(removed)).not.toContain("Receipt milk");

    const stored = { success: true, item: { id: "private-item-id" } };
    const foreignKey = key();
    d1.insert("IdempotencyRecord", {
      id: "capint-foreign-record", scope: `user:${OTHER_PARENT}`, key: foreignKey, family_id: FAMILY, user_id: OTHER_PARENT,
      action: captureAction, request_hash: hash, response_status: 200, response_body: stored,
      created_at: new Date(), expires_at: new Date(Date.now() + 60_000),
    });
    expect(await (await receipt(OTHER_PARENT, foreignKey, captureAction, hash)).json()).toEqual({ state: "absent" });

    const expiredKey = key();
    d1.insert("IdempotencyRecord", {
      id: "capint-expired-record", scope: `user:${PARENT}`, key: expiredKey, family_id: FAMILY, user_id: PARENT,
      action: captureAction, request_hash: hash, response_status: 200, response_body: stored,
      created_at: new Date(), expires_at: new Date(Date.now() - 1),
    });
    expect(await (await receipt(PARENT, expiredKey, captureAction, hash)).json()).toEqual({ state: "expired" });
  });
});
