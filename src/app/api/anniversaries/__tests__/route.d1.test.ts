/**
 * Anniversaries routes on D1 (#499 follow-up; ported from the PostgreSQL
 * route.integration.test.ts, retire-postgres step 3).
 *
 * Real route handlers, real signed sessions and the real D1 migrations on
 * node:sqlite through the shared harness. Covers keyed replay, in-progress
 * receipts, replay after delete, family/role/feature re-checks on replay and
 * the teen ownership rules.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { POST } from "../route";
import { DELETE, PATCH } from "../[id]/route";

const FAMILY = "ann-family";
const OTHER_FAMILY = "ann-other-family";
const PARENT = "ann-parent";
const SECOND_PARENT = "ann-second-parent";
const TEEN = "ann-teen";
const OTHER_PARENT = "ann-other-parent";
const BASE_BODY = {
  name: "Route integration birthday",
  type: "birthday" as const,
  date: "2026-12-01",
  notes: "synthetic",
};

describe("anniversaries routes on D1", () => {
  const d1 = useD1();

  const req = (userId: string, body?: unknown, key?: string, method?: string) =>
    routeRequest("/api/anniversaries", {
      as: userId,
      body,
      method: method ?? (body === undefined ? "DELETE" : undefined),
      headers: key ? { "Idempotency-Key": key } : undefined,
    });
  const patch = (userId: string, body: unknown, key?: string) => req(userId, body, key, "PATCH");
  const count = (familyId: string) => d1.count("Anniversary", "family_id = ?", familyId);
  const row = (id: string) => d1.get<{ name: string; created_by: string }>('SELECT name, created_by FROM "Anniversary" WHERE id = ?', id);
  const receipt = (userId: string, key: string) =>
    d1.get<{ response_status: number | null }>('SELECT response_status FROM "IdempotencyRecord" WHERE scope = ? AND key = ?', `user:${userId}`, key);
  const addDate = (id: string, name: string, createdBy: string, date: string) =>
    d1.insert("Anniversary", { id, family_id: FAMILY, name, type: "custom", date: new Date(date), created_by: createdBy, created_at: new Date() });

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY,
      features: { anniversaries: true },
      members: [
        { id: PARENT, role: "parent" },
        { id: SECOND_PARENT, role: "parent" },
        { id: TEEN, role: "teen" },
      ],
    });
    d1.seed.household({ id: OTHER_FAMILY, features: { anniversaries: true }, members: [{ id: OTHER_PARENT, role: "parent" }] });
  });

  it("replays a keyed create after a lost response and rejects changed body", async () => {
    const key = "ann-create-replay-20261018";
    const first = await POST(req(PARENT, BASE_BODY, key));
    expect(first.status).toBe(201);
    const firstBody = (await json(first)).body;
    expect(firstBody.date).toMatchObject({ can_edit: true, can_delete: true });

    const replay = await POST(req(PARENT, BASE_BODY, key));
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(firstBody);

    const changed = await POST(req(PARENT, { ...BASE_BODY, name: "Changed request" }, key));
    expect(changed.status).toBe(422);
    expect((await json(changed)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(count(FAMILY)).toBe(1);
  });

  it("returns the canonical in-progress response without writing a row", async () => {
    const key = "ann-create-in-progress-20261018";
    d1.insert("IdempotencyRecord", {
      id: "receipt-in-progress",
      scope: `user:${PARENT}`,
      key,
      family_id: FAMILY,
      user_id: PARENT,
      action: "anniversary.create",
      request_hash: hashIdempotentRequest("anniversary.create", BASE_BODY),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    });

    const response = await POST(req(PARENT, BASE_BODY, key));
    expect(response.status).toBe(409);
    expect((await json(response)).body.error).toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS", retryable: true });
    expect(count(FAMILY)).toBe(0);
  });

  it("replays a completed delete after its row is gone", async () => {
    addDate("ann-delete", "Delete replay", PARENT, "2026-12-02T00:00:00.000Z");
    const key = "ann-delete-replay-20261018";
    const first = await DELETE(req(PARENT, undefined, key), params({ id: "ann-delete" }));
    expect(first.status).toBe(200);
    const firstBody = (await json(first)).body;
    expect(row("ann-delete")).toBeUndefined();

    const replay = await DELETE(req(PARENT, undefined, key), params({ id: "ann-delete" }));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(firstBody);
  });

  it("replays a completed update without resurrecting a deleted row", async () => {
    addDate("ann-update", "Update replay", PARENT, "2026-12-03T00:00:00.000Z");
    const key = "ann-update-replay-20261018";
    const body = { name: "Updated replay" };
    const first = await PATCH(patch(PARENT, body, key), params({ id: "ann-update" }));
    expect(first.status).toBe(200);
    const firstBody = (await json(first)).body;
    d1.run('DELETE FROM "Anniversary" WHERE id = ?', "ann-update");

    const replay = await PATCH(patch(PARENT, body, key), params({ id: "ann-update" }));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(firstBody);
    expect(row("ann-update")).toBeUndefined();
  });

  it("does not replay a family receipt after the authenticated user moves", async () => {
    const key = "ann-create-family-scope-20261018";
    expect((await POST(req(PARENT, BASE_BODY, key))).status).toBe(201);

    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', OTHER_FAMILY, PARENT);
    const moved = await POST(req(PARENT, BASE_BODY, key));
    expect(moved.status).toBe(422);
    expect((await json(moved)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(count(OTHER_FAMILY)).toBe(0);
  });

  it("returns live grants for a teen's own edit while retaining parent-only delete", async () => {
    const created = await POST(req(TEEN, BASE_BODY));
    expect(created.status).toBe(201);
    const createdBody = (await json(created)).body;
    expect(createdBody.date).toMatchObject({ can_edit: true, can_delete: false });

    const rowId = createdBody.date.id;
    const updated = await PATCH(patch(TEEN, { name: "Teen edited date" }, "ann-teen-edit-20261018"), params({ id: rowId }));
    expect(updated.status).toBe(200);
    expect((await json(updated)).body.date).toMatchObject({ name: "Teen edited date", can_edit: true, can_delete: false });

    const deniedDelete = await DELETE(req(TEEN, undefined, "ann-teen-delete-20261018"), params({ id: rowId }));
    expect(deniedDelete.status).toBe(403);
    expect(row(rowId)).toMatchObject({ name: "Teen edited date", created_by: TEEN });
  });

  it("reprojects a completed parent create replay after a child downgrade", async () => {
    const key = "ann-create-role-replay-20261018";
    const first = await POST(req(PARENT, BASE_BODY, key));
    expect(first.status).toBe(201);
    expect((await json(first)).body.date).toMatchObject({ can_edit: true, can_delete: true });

    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "child", PARENT);
    const replay = await POST(req(PARENT, BASE_BODY, key));
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body.date).toMatchObject({ can_edit: true, can_delete: false });
    expect(count(FAMILY)).toBe(1);
  });

  it("denies a completed receipt when the feature is turned off", async () => {
    const key = "ann-create-feature-off-20261018";
    expect((await POST(req(PARENT, BASE_BODY, key))).status).toBe(201);

    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ anniversaries: false }), FAMILY);
    const denied = await POST(req(PARENT, BASE_BODY, key));
    expect(denied.status).toBe(403);
    expect((await json(denied)).body.error).toBe("This feature is turned off for your family");
    expect(count(FAMILY)).toBe(1);
    expect(receipt(PARENT, key)).toMatchObject({ response_status: 201 });
  });

  it("denies a parent receipt replay after the actor is downgraded to child", async () => {
    addDate("ann-role", "Role replay", SECOND_PARENT, "2026-12-04T00:00:00.000Z");
    const key = "ann-update-role-replay-20261018";
    const body = { name: "Parent updated role replay" };
    expect((await PATCH(patch(PARENT, body, key), params({ id: "ann-role" }))).status).toBe(200);
    d1.run('DELETE FROM "Anniversary" WHERE id = ?', "ann-role");

    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "child", PARENT);
    const denied = await PATCH(patch(PARENT, body, key), params({ id: "ann-role" }));
    expect(denied.status).toBe(403);
    expect((await json(denied)).body.error).toBe("You can only edit dates you added");
    expect(row("ann-role")).toBeUndefined();
    expect(receipt(PARENT, key)).toMatchObject({ response_status: 200 });
  });

  it("keeps each household's dates to itself", async () => {
    addDate("ann-own", "Own date", PARENT, "2026-12-05T00:00:00.000Z");
    const { GET } = await import("../route");
    const mine = await json(await GET(routeRequest("/api/anniversaries", { as: PARENT })));
    const theirs = await json(await GET(routeRequest("/api/anniversaries", { as: OTHER_PARENT })));
    expect(mine.body.dates.map((d: { id: string }) => d.id)).toEqual(["ann-own"]);
    expect(theirs.body.dates).toEqual([]);

    // Another household's date is 403 (as on PostgreSQL); a missing one 404.
    const foreignEdit = await PATCH(patch(OTHER_PARENT, { name: "Hijack" }), params({ id: "ann-own" }));
    expect(foreignEdit.status).toBe(403);
    const foreignDelete = await DELETE(req(OTHER_PARENT), params({ id: "ann-own" }));
    expect(foreignDelete.status).toBe(403);
    expect((await json(foreignDelete)).body).toEqual({ error: "Forbidden" });
    expect(row("ann-own")).toMatchObject({ name: "Own date" });
    expect((await PATCH(patch(OTHER_PARENT, { name: "Hijack" }), params({ id: "ann-missing" }))).status).toBe(404);
    expect((await DELETE(req(OTHER_PARENT), params({ id: "ann-missing" }))).status).toBe(404);
  });
});
