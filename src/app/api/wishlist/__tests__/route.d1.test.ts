/**
 * Wishlist mutation receipts on D1 (ported from the PostgreSQL
 * route.integration.test.ts, retire-postgres step 3).
 *
 * Real route handlers, real signed sessions checked against the D1 User row
 * and the real D1 migrations: same-key creates converge to one row and
 * receipt, in-progress and changed-body receipts, edit/status replays that
 * re-check role, ownership and the feature flag, a delete replay that does
 * not resurrect the item, and household isolation.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { GET, POST } from "../route";
import { DELETE, PATCH } from "../[id]/route";
import { PATCH as SET_STATUS } from "../[id]/status/route";

const FAMILY = "wishlist-route-int-family";
const OTHER_FAMILY = "wishlist-route-int-other-family";
const PARENT = "wishlist-route-int-parent";
const TEEN = "wishlist-route-int-teen";
const CHILD = "wishlist-route-int-child";
const OTHER_PARENT = "wishlist-route-int-other-parent";

const BASE_BODY = {
  title: "Route integration bike",
  link: "https://example.test/bike",
  description: "synthetic wishlist item",
  approx_price: 12.5,
};

describe("Wishlist routes on D1", () => {
  const d1 = useD1();

  const request = (userId: string, body?: unknown, key?: string, path = "/api/wishlist", method?: string) =>
    routeRequest(path, { as: userId, body, method, headers: key ? { "Idempotency-Key": key } : undefined });
  const patch = (userId: string, id: string, body: unknown, key?: string) =>
    PATCH(request(userId, body, key, `/api/wishlist/${id}`, "PATCH"), params({ id }));
  const setStatus = (userId: string, id: string, body: unknown, key?: string) =>
    SET_STATUS(request(userId, body, key, `/api/wishlist/${id}/status`, "PATCH"), params({ id }));
  const setRole = (id: string, role: string) => d1.run('UPDATE "User" SET role = ? WHERE id = ?', role, id);
  const itemCount = (familyId = FAMILY) => d1.count("WishlistItem", "family_id = ?", familyId);

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY,
      name: "Wishlist route integration household",
      features: { wishlist: true },
      members: [
        { id: PARENT, role: "parent", name: "Wishlist route parent" },
        { id: TEEN, role: "teen", name: "Wishlist route teen" },
        { id: CHILD, role: "child", name: "Wishlist route child" },
      ],
    });
    d1.seed.household({ id: OTHER_FAMILY, features: { wishlist: true }, members: [{ id: OTHER_PARENT, role: "parent" }] });
  });

  it("converges overlapping same-key creates to one row and receipt", async () => {
    const key = "wishlist-create-concurrent-20261018";
    const zeroPriceBody = { ...BASE_BODY, approx_price: 0 };
    const responses = await Promise.all([POST(request(PARENT, zeroPriceBody, key)), POST(request(PARENT, zeroPriceBody, key))]);
    expect(responses.every(({ status }) => status === 201 || status === 409)).toBe(true);
    const winner = responses.find((r) => r.status === 201 && r.headers.get("Idempotency-Replayed") !== "true");
    expect(winner).toBeDefined();
    const winnerBody = (await json(winner!)).body;

    const retry = await POST(request(PARENT, zeroPriceBody, key));
    expect(retry.status).toBe(201);
    expect(retry.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(retry)).body).toEqual(winnerBody);
    expect(winnerBody.item.approx_price).toBe("0");

    const listed = await json(await GET(request(PARENT)));
    expect(listed.status).toBe(200);
    expect(listed.body.items.find((item: { id: string }) => item.id === winnerBody.item.id).approx_price).toBe("0");
    expect(itemCount()).toBe(1);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND scope = ? AND key = ? AND response_status = 201", FAMILY, `user:${PARENT}`, key)).toBe(1);
  });

  it("returns in-progress and conflict responses without duplicate effects", async () => {
    const inProgressKey = "wishlist-create-in-progress-20261018";
    d1.insert("IdempotencyRecord", {
      id: "wishlist-receipt-in-progress",
      scope: `user:${PARENT}`,
      key: inProgressKey,
      family_id: FAMILY,
      user_id: PARENT,
      action: "wishlist.create",
      request_hash: hashIdempotentRequest("wishlist.create", BASE_BODY),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    });
    const inProgress = await POST(request(PARENT, BASE_BODY, inProgressKey));
    expect(inProgress.status).toBe(409);
    expect((await json(inProgress)).body.error).toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS", retryable: true });
    expect(itemCount()).toBe(0);

    const conflictKey = "wishlist-create-conflict-20261018";
    expect((await POST(request(PARENT, BASE_BODY, conflictKey))).status).toBe(201);
    const conflict = await POST(request(PARENT, { ...BASE_BODY, title: "Different body" }, conflictKey));
    expect(conflict.status).toBe(422);
    expect((await json(conflict)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(itemCount()).toBe(1);
  });

  it("replays edit and status while applying current role, ownership and feature checks", async () => {
    const created = await POST(request(TEEN, BASE_BODY));
    expect(created.status).toBe(201);
    const itemId = (await json(created)).body.item.id;

    const editKey = "wishlist-edit-replay-20261018";
    const editBody = { title: "Teen edit" };
    const firstEdit = await patch(TEEN, itemId, editBody, editKey);
    expect(firstEdit.status).toBe(200);
    const firstEditBody = (await json(firstEdit)).body;
    const editReplay = await patch(TEEN, itemId, editBody, editKey);
    expect(editReplay.status).toBe(200);
    expect(editReplay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(editReplay)).body).toEqual(firstEditBody);

    setRole(TEEN, "child");
    expect((await patch(TEEN, itemId, editBody, editKey)).status).toBe(200); // still owns it
    setRole(TEEN, "teen");

    const parentEditKey = "wishlist-parent-edit-role-replay-20261018";
    const parentEditBody = { title: "Parent moderation edit" };
    expect((await patch(PARENT, itemId, parentEditBody, parentEditKey)).status).toBe(200);
    setRole(PARENT, "child");
    expect((await patch(PARENT, itemId, parentEditBody, parentEditKey)).status).toBe(403);
    setRole(PARENT, "parent");

    const statusKey = "wishlist-status-replay-20261018";
    expect((await setStatus(PARENT, itemId, { status: "received" }, statusKey)).status).toBe(200);
    const statusReplay = await setStatus(PARENT, itemId, { status: "received" }, statusKey);
    expect(statusReplay.status).toBe(200);
    expect(statusReplay.headers.get("Idempotency-Replayed")).toBe("true");

    setRole(PARENT, "child");
    expect((await setStatus(PARENT, itemId, { status: "received" }, statusKey)).status).toBe(403);
    setRole(PARENT, "parent");

    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ wishlist: false }), FAMILY);
    expect((await patch(TEEN, itemId, editBody, editKey)).status).toBe(403);
  });

  it("replays a keyed delete after removal without resurrecting the item", async () => {
    const created = await POST(request(CHILD, BASE_BODY));
    expect(created.status).toBe(201);
    const itemId = (await json(created)).body.item.id;
    const key = "wishlist-delete-replay-20261018";
    const del = () => DELETE(request(CHILD, undefined, key, `/api/wishlist/${itemId}`, "DELETE"), params({ id: itemId }));
    const first = await del();
    expect(first.status).toBe(200);
    const firstBody = (await json(first)).body;
    expect(d1.count("WishlistItem", "id = ?", itemId)).toBe(0);

    const replay = await del();
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(firstBody);
    expect(d1.count("WishlistItem", "id = ?", itemId)).toBe(0);
  });

  it("keeps each household's wishlist to itself", async () => {
    const created = await POST(request(PARENT, BASE_BODY));
    const itemId = (await json(created)).body.item.id;
    const theirs = await json(await GET(request(OTHER_PARENT)));
    expect(theirs.body.items).toEqual([]);
    expect((await patch(OTHER_PARENT, itemId, { title: "Hijack" })).status).toBe(404);
    expect((await setStatus(OTHER_PARENT, itemId, { status: "received" })).status).toBe(404);
    expect((await DELETE(request(OTHER_PARENT, undefined, undefined, `/api/wishlist/${itemId}`, "DELETE"), params({ id: itemId }))).status).toBe(404);
    expect(d1.get('SELECT title, status FROM "WishlistItem" WHERE id = ?', itemId)).toMatchObject({ title: BASE_BODY.title });
    expect(itemCount(OTHER_FAMILY)).toBe(0);
  });
});
