/**
 * GET /api/chores opt-in paging (O-19) on D1 (ported from the PostgreSQL
 * paging.integration.test.ts, retire-postgres step 3).
 *
 * Walking every page with `limit`/`cursor` returns each of the household's
 * chores exactly once in (due_date, id) order, including chores that share a
 * due date across a page boundary, and never another household's. Without
 * `limit` the route still returns everything with no `nextCursor`.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { CHORE_HISTORY_ORDER, encodeChoreCursor } from "@/lib/chore-paging";
import { GET } from "../route";

const FAM = "chpgd1-family";
const FAM2 = "chpgd1-family-2";
const PARENT = "chpgd1-parent";
const OTHER = "chpgd1-other";
const ids = (order: number[]) => order.map((i) => `chpgd1-a-${i}`);

describe("chores paging on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: "parent", name: "Robin" }] });
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: "parent", name: "Other" }] });
    // 7 chores, several sharing a due date, so page boundaries fall inside a tie.
    const days = ["2026-10-01", "2026-10-01", "2026-10-01", "2026-10-02", "2026-10-02", "2026-10-03", "2026-10-04"];
    d1.insert(
      "Chore",
      days.map((d, i) => ({
        id: `chpgd1-a-${i}`,
        family_id: FAM,
        title: `Chore ${i}`,
        assigned_to: PARENT,
        created_by: PARENT,
        due_date: new Date(`${d}T09:00:00Z`),
      })),
    );
    d1.insert("Chore", {
      id: "chpgd1-b-0",
      family_id: FAM2,
      title: "Other household chore",
      assigned_to: OTHER,
      created_by: OTHER,
      due_date: new Date("2026-10-01T09:00:00Z"),
    });
  });

  async function walk(first: string | null, extra: Record<string, string> = {}) {
    const seen: string[] = [];
    let cursor = first;
    let pages = 0;
    do {
      const query: Record<string, string> = { limit: "2", ...extra };
      if (cursor) query.cursor = cursor;
      const res = await json(await GET(routeRequest("/api/chores", { as: PARENT, query })));
      expect(res.status).toBe(200);
      expect(res.body.chores.length).toBeLessThanOrEqual(2);
      seen.push(...res.body.chores.map((c: { id: string }) => c.id));
      cursor = res.body.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(10);
    } while (cursor);
    return { seen, pages };
  }

  it("walks every page once, in (due_date, id) order, household-scoped", async () => {
    const { seen, pages } = await walk(null);
    expect(pages).toBe(4);
    expect(seen).toEqual(ids([0, 1, 2, 3, 4, 5, 6]));
    expect(seen).not.toContain("chpgd1-b-0");
  });

  it("walks newest first with order=desc, every chore once, household-scoped", async () => {
    const { seen, pages } = await walk(null, { order: "desc" });
    expect(pages).toBe(4);
    expect(seen).toEqual(ids([6, 5, 4, 3, 2, 1, 0]));
    expect(seen).not.toContain("chpgd1-b-0");
  });

  it("continues the chores page's newest-first first page from its cursor", async () => {
    // What /dashboard/chores does for history: the first page in
    // CHORE_HISTORY_ORDER, then "Load more" through the API.
    const firstPage = d1.all<{ id: string; due_date: number }>(
      'SELECT id, due_date FROM "Chore" WHERE family_id = ? ORDER BY due_date DESC, id DESC LIMIT 3',
      FAM,
    );
    const last = firstPage[firstPage.length - 1];
    const rest = await walk(encodeChoreCursor({ id: last.id, due_date: new Date(last.due_date) }), { order: CHORE_HISTORY_ORDER });
    expect([...firstPage.map((c) => c.id), ...rest.seen]).toEqual(ids([6, 5, 4, 3, 2, 1, 0]));
  });

  it("rejects an unknown order", async () => {
    const res = await GET(routeRequest("/api/chores", { as: PARENT, query: { limit: "2", order: "sideways" } }));
    expect(res.status).toBe(400);
  });

  it("is unchanged without limit: every chore, no nextCursor", async () => {
    const res = await json(await GET(routeRequest("/api/chores", { as: PARENT })));
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("nextCursor");
    expect(res.body.chores.map((c: { id: string }) => c.id).sort()).toEqual(ids([0, 1, 2, 3, 4, 5, 6]).sort());
  });
});
