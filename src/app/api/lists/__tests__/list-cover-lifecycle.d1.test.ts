/**
 * Canonical list creation and private cover lifecycle on D1 (ported from the
 * PostgreSQL list-cover-lifecycle.integration.test.ts, retire-postgres step 3).
 *
 * Postgres held an advisory lock and changed state while the request waited.
 * On D1 the create is planned from captured reads and committed in one batch
 * guarded by those reads, so the equivalent is a change landing between the
 * plan and its batch: the guard fails, the plan is rebuilt, and the request
 * answers from the new state. A hooked binding makes that change just before
 * the first write batch.
 */
import { json, routeRequest, setCloudflareTestEnv, useD1 } from "@/__tests__/helpers/d1-harness";
import type { D1Store } from "@/lib/cloudflare/database";
import { POST } from "../create/route";

const HOME = "lcint-home", OTHER = "lcint-other", USER = "lcint-user", OTHER_USER = "lcint-other-user";
const filename = "abababababababab.jpg", cover = `/api/files/chores/${filename}`;

describe("canonical list creation and private cover lifecycle on D1", () => {
  const d1 = useD1();
  const request = (withCover: boolean, as = USER) =>
    routeRequest("/api/lists/create", {
      as,
      body: { name: "Private fixture checklist", type: "custom", ...(withCover ? { image_url: cover } : {}) },
    });
  const lists = (familyId = HOME) => d1.count("List", "family_id = ?", familyId);

  /** Run `change` once, just before the first write batch reaches the database. */
  function beforeFirstBatch(change: () => void) {
    const base = d1.db as unknown as D1Store & { batch: (s: unknown[]) => Promise<unknown> };
    let fired = false;
    const wrap = (session: typeof base) => ({
      prepare: session.prepare.bind(session),
      exec: (session as unknown as { exec: (q: string) => unknown }).exec,
      batch: async (statements: unknown[]) => {
        if (!fired) {
          fired = true;
          change();
        }
        return session.batch(statements);
      },
    });
    setCloudflareTestEnv({ DB: { ...wrap(base), withSession: () => wrap(base.withSession("first-primary") as typeof base) } });
    return () => fired;
  }

  beforeEach(() => {
    d1.seed.household({ id: HOME, features: { lists: true }, members: [{ id: USER, role: "parent" }] });
    d1.seed.household({ id: OTHER, features: { lists: true }, members: [{ id: OTHER_USER, role: "parent" }] });
    d1.insert("Upload", {
      id: "lcint-upload",
      family_id: HOME,
      uploaded_by: USER,
      filename,
      content_type: "image/jpeg",
      size_bytes: 100,
      created_at: new Date("2020-01-01"),
    });
  });

  it.each([false, true])("creates a list (cover %s) for a current parent", async (withCover) => {
    const res = await json(await POST(request(withCover)));
    expect(res.status).toBe(200);
    expect(res.body.list).toMatchObject({ family_id: HOME, image_url: withCover ? cover : null });
    expect(d1.count("List", "family_id = ? AND image_url IS ?", HOME, withCover ? cover : null)).toBe(1);
  });

  it.each([false, true])("refuses a request whose session is revoked before its write lands (cover %s)", async (withCover) => {
    const fired = beforeFirstBatch(() => d1.run('UPDATE "User" SET token_version = token_version + 1 WHERE id = ?', USER));
    const result = await POST(request(withCover));
    expect(fired()).toBe(true);
    expect(result.status).toBe(401);
    expect(lists()).toBe(0);
  });

  it("refuses a cover removed by cleanup before the attachment's write lands", async () => {
    const fired = beforeFirstBatch(() => d1.run('DELETE FROM "Upload" WHERE id = ?', "lcint-upload"));
    const result = await POST(request(true));
    expect(fired()).toBe(true);
    expect(result.status).toBe(400);
    expect(lists()).toBe(0);
  });

  it("refuses a missing cover and another household's cover", async () => {
    d1.run('DELETE FROM "Upload" WHERE id = ?', "lcint-upload");
    d1.insert("Upload", { id: "lcint-foreign-upload", family_id: OTHER, uploaded_by: OTHER_USER, filename, content_type: "image/jpeg", size_bytes: 100 });
    expect((await POST(request(true))).status).toBe(400);
    expect(lists()).toBe(0);
    expect(lists(OTHER)).toBe(0);
  });
});
