/**
 * Private location writes on D1 (ported from the PostgreSQL
 * route.integration.test.ts, retire-postgres step 3).
 *
 * Postgres proved that a write waiting on the membership advisory locks
 * re-read role and feature state once it got the lock. D1 has no locks: each
 * write is one atomic batch carrying actor/feature guards and read witnesses.
 * Here the role or feature flag is changed in the gap between the route's
 * reads and its write batch (the window the Postgres lock covered): the
 * guarded batch is refused, the command re-reads and refuses, and nothing is
 * written. D1 difference: a role change mid-request makes the request's
 * session snapshot stale, so the re-read answers 401 (Postgres: 403); a
 * feature change answers 403 as on Postgres. Same-key creates converge on one row, changed payload reuse is
 * refused, and households stay isolated.
 */
import { json, params, routeRequest, setCloudflareTestEnv, useD1, type HarnessStatement } from "@/__tests__/helpers/d1-harness";
import type { D1Store } from "@/lib/cloudflare/database";
import { GET, POST } from "../route";
import { DELETE, PATCH } from "../[id]/route";

const FAMILY = "locations-route-int-family";
const OTHER_FAMILY = "locations-route-int-other";
const PARENT = "locations-route-int-parent";
const OTHER_PARENT = "locations-route-int-other-parent";
const KEY = "locations-route-key-20261012";

describe("locations routes on D1", () => {
  const d1 = useD1();
  /** Runs once, right before the next batch that writes reaches the database. */
  let beforeNextWrite: (() => void) | null = null;

  const request = (userId: string, body: unknown = { label: "School", address: "2 Main Street" }, key: string | null = KEY, method?: string) =>
    routeRequest("/api/locations", { as: userId, body, method, headers: key ? { "Idempotency-Key": key } : undefined });
  const locationCount = (familyId = FAMILY) => d1.count("FamilyLocation", "family_id = ?", familyId);
  const setRole = (role: string) => d1.run('UPDATE "User" SET role = ? WHERE id = ?', role, PARENT);

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  beforeEach(() => {
    d1.seed.household({ id: FAMILY, name: "Locations route integration household", features: { locations: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: OTHER_FAMILY, features: { locations: true }, members: [{ id: OTHER_PARENT, role: "parent" }] });

    // Interpose on env.DB: tag statements with their SQL so a test can act
    // between the route's reads and its first write batch.
    beforeNextWrite = null;
    const writes = new WeakSet<object>();
    const tag = (statement: HarnessStatement, write: boolean): HarnessStatement => {
      const wrapped: HarnessStatement = { ...statement, bind: (...values: unknown[]) => tag(statement.bind(...values), write) };
      if (write) writes.add(wrapped);
      return wrapped;
    };
    const intercept = (session: D1Store): D1Store => {
      const raw = session as unknown as { prepare: (q: string) => HarnessStatement; batch: (s: HarnessStatement[]) => Promise<unknown> };
      return {
        ...session,
        prepare: (q: string) => tag(raw.prepare(q), /^\s*(INSERT|UPDATE|DELETE)\b/i.test(q)),
        batch: async (statements: HarnessStatement[]) => {
          if (beforeNextWrite && statements.some((s) => writes.has(s))) {
            const hook = beforeNextWrite;
            beforeNextWrite = null;
            hook();
          }
          return raw.batch(statements);
        },
      } as unknown as D1Store;
    };
    const real = d1.db;
    setCloudflareTestEnv({ DB: { ...intercept(real), withSession: () => intercept(real.withSession("first-primary") as unknown as D1Store) } });
  });

  it("converges concurrent same-key creates and reads back the one returned id", async () => {
    const body = { label: "School", address: "2 Main Street" };
    const responses = await Promise.all(Array.from({ length: 8 }, () => POST(request(PARENT, body))));
    expect(responses.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const replay = await POST(request(PARENT, body));
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    const replayBody = (await json(replay)).body;
    expect(replayBody.location.id).toEqual(expect.any(String));
    expect(locationCount()).toBe(1);
    const readback = await json(await GET(request(PARENT, undefined, null)));
    expect(readback.status).toBe(200);
    expect(readback.body.locations).toEqual([expect.objectContaining({ id: replayBody.location.id, label: "School" })]);
  });

  it("refuses the create when the parent role changes before its batch", async () => {
    beforeNextWrite = () => setRole("teen");
    const res = await POST(request(PARENT, { label: "Office", address: "3 Main" }, "locations-route-role-race-20261012"));
    expect(res.status).toBe(401); // stale session role (Postgres: 403)
    expect(locationCount()).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND response_status IS NOT NULL", FAMILY)).toBe(0);
  });

  it("authorizes a completed replay against the current role", async () => {
    const key = "locations-route-replay-role-race-20261012";
    const body = { label: "Replay office", address: "7 Main" };
    expect((await POST(request(PARENT, body, key))).status).toBe(201);
    setRole("teen");
    const replay = await POST(request(PARENT, body, key));
    expect(replay.status).toBe(403);
    expect(locationCount()).toBe(1);
  });

  it("refuses PATCH and DELETE when the role changes before their batch", async () => {
    const patchId = "locations-route-patch-role-race-20261012";
    const deleteId = "locations-route-delete-role-race-20261012";
    d1.insert("FamilyLocation", [
      { id: patchId, family_id: FAMILY, user_id: PARENT, label: "Patch race", address: "4 Main", is_primary: false },
      { id: deleteId, family_id: FAMILY, user_id: PARENT, label: "Delete race", address: "6 Main", is_primary: false },
    ]);

    beforeNextWrite = () => setRole("teen");
    const patched = await PATCH(request(PARENT, { label: "Changed", address: "5 Main" }, null, "PATCH"), params({ id: patchId }));
    expect(patched.status).toBe(401); // stale session role (Postgres: 403)
    expect(d1.get('SELECT label, address FROM "FamilyLocation" WHERE id = ?', patchId)).toEqual({ label: "Patch race", address: "4 Main" });

    setRole("parent");
    beforeNextWrite = () => setRole("teen");
    const deleted = await DELETE(routeRequest(`/api/locations/${deleteId}`, { as: PARENT, method: "DELETE" }), params({ id: deleteId }));
    expect(deleted.status).toBe(401); // stale session role (Postgres: 403)
    expect(d1.count("FamilyLocation", "id = ?", deleteId)).toBe(1);
  });

  it("re-checks the feature flag when it is turned off before the create batch", async () => {
    beforeNextWrite = () => d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ locations: false }), FAMILY);
    const response = await POST(request(PARENT, { label: "Feature race", address: "8 Main" }, "locations-route-feature-race-20261012"));
    expect(response.status).toBe(403);
    expect((await json(response)).body).toEqual({ error: "This feature is turned off for your family" });
    expect(locationCount()).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ? AND response_status IS NOT NULL", FAMILY)).toBe(0);
    expect(d1.get('SELECT role FROM "User" WHERE id = ?', PARENT)).toEqual({ role: "parent" });
  });

  it("refuses changed payload reuse without a second private row", async () => {
    const key = "locations-route-changed-20261012";
    expect((await POST(request(PARENT, { label: "School", address: "2 Main" }, key))).status).toBe(201);
    const changed = await POST(request(PARENT, { label: "Work", address: "3 Main" }, key));
    expect(changed.status).toBe(422);
    expect(locationCount()).toBe(1);
  });

  it("keeps each household's locations to itself", async () => {
    const created = await POST(request(PARENT, { label: "School", address: "2 Main" }, "locations-route-own-20261012"));
    const id = (await json(created)).body.location.id;
    expect((await json(await GET(request(OTHER_PARENT, undefined, null)))).body.locations).toEqual([]);
    expect((await PATCH(request(OTHER_PARENT, { label: "Hijack", address: "9 Main" }, null, "PATCH"), params({ id }))).status).toBe(404);
    expect((await DELETE(routeRequest(`/api/locations/${id}`, { as: OTHER_PARENT, method: "DELETE" }), params({ id }))).status).toBe(404);
    expect(d1.get('SELECT label FROM "FamilyLocation" WHERE id = ?', id)).toEqual({ label: "School" });
    expect(locationCount(OTHER_FAMILY)).toBe(0);
  });
});
