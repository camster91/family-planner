/**
 * GET /api/search on D1 (route inventory F-3; ported from the PostgreSQL
 * search.integration.test.ts, retire-postgres step 3).
 *
 * Real route handler, real signed sessions and the real D1 migrations:
 * case-insensitive LIKE matching with escaped wildcards, list items through
 * their list, feature flags, child role gates, ordering and household
 * isolation. scripts/cloudflare/fixtures/search.ts covers the same library in
 * workerd.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { GET } from "../route";

const FAM = "srchint-family";
const FAM2 = "srchint-family-2";
const PARENT = "srchint-parent";
const CHILD = "srchint-child";
const OTHER = "srchint-other";
const ON = { meals: true, notes: true, inventory: true };

type Row = { type: string; id: string; title: string; href: string };

describe("household search on D1", () => {
  const d1 = useD1({ perFile: true });

  async function search(as: string, q: string): Promise<Row[]> {
    const res = await json(await GET(routeRequest("/api/search", { as, query: { q } })));
    expect(res.status).toBe(200);
    return res.body.results;
  }

  beforeAll(() => {
    d1.seed.household({ id: FAM, name: "Search home", features: ON, members: [{ id: PARENT, role: "parent", name: "Robin Pancake" }, { id: CHILD, role: "child", name: "Kit" }] });
    d1.seed.household({ id: FAM2, name: "Search other", features: ON, members: [{ id: OTHER, role: "parent", name: "Pancake Other" }] });
    const start = new Date("2026-10-03T09:00:00Z");
    for (const [family_id, created_by, tag] of [
      [FAM, PARENT, "Mine"],
      [FAM2, OTHER, "Theirs"],
    ] as const) {
      d1.insert("Event", { id: `${tag}-event`, family_id, created_by, title: `${tag} pancake breakfast`, start_time: start, end_time: start });
      d1.insert("Chore", { id: `${tag}-chore`, family_id, created_by, assigned_to: created_by, title: `${tag} pancake pan wash`, due_date: start });
      d1.insert("List", { id: `${tag}-list`, family_id, created_by, name: `${tag} pancake supplies`, type: "grocery" });
      d1.insert("ListItem", { id: `${tag}-item`, list_id: `${tag}-list`, added_by: created_by, content: `${tag} PANCAKE mix` });
      d1.insert("Recipe", { id: `${tag}-recipe`, family_id, created_by, title: `${tag} pancakes`, description: "fluffy" });
      d1.insert("PinnedNote", { id: `${tag}-note`, family_id, created_by, title: `${tag} note`, body: "pancake day is Tuesday" });
      d1.insert("InventoryItem", { id: `${tag}-syrup`, family_id, added_by: created_by, name: `${tag} pancake syrup` });
      d1.insert("InventoryItem", { id: `${tag}-old`, family_id, added_by: created_by, name: `${tag} old pancake`, status: "consumed" });
    }
    d1.insert("InventoryItem", { id: "flour", family_id: FAM, added_by: PARENT, name: "500 g flour" });
  });

  it("finds every type case-insensitively, in the caller household only", async () => {
    const rows = await search(PARENT, "pAnCaKe");
    expect(rows.map((r) => [r.type, r.title])).toEqual([
      ["member", "Robin Pancake"],
      ["event", "Mine pancake breakfast"],
      ["chore", "Mine pancake pan wash"],
      ["list", "Mine pancake supplies"],
      ["list_item", "Mine PANCAKE mix"],
      ["recipe", "Mine pancakes"],
      ["note", "Mine note"],
      ["inventory", "Mine pancake syrup"],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/Theirs|Pancake Other|old pancake/);
    const other = await search(OTHER, "pancake");
    expect(other.length).toBe(8);
    expect(JSON.stringify(other)).not.toMatch(/Mine|Robin/);
  });

  it("a child gets only household lists, list items, notes and food", async () => {
    const rows = await search(CHILD, "pancake");
    expect(rows.map((r) => r.type)).toEqual(["list", "list_item", "note", "inventory"]);
    expect(rows.find((row) => row.type === "note")).toEqual({
      type: "note",
      id: expect.any(String),
      title: "Mine note",
      subtitle: "Note",
      href: "/dashboard/notes",
    });
    expect(JSON.stringify(rows)).not.toMatch(/Theirs|Pancake Other|pancake day is Tuesday|old pancake/);
  });

  it("treats % and _ as plain characters, not wildcards", async () => {
    expect(await search(PARENT, "50%")).toEqual([]);
    expect(await search(PARENT, "5_0")).toEqual([]);
    // A trailing backslash is a character too, not a broken pattern.
    expect(await search(PARENT, "flour\\")).toEqual([]);
    expect((await search(PARENT, "500")).map((r) => r.title)).toEqual(["500 g flour"]);
  });

  it("leaves out a type once its feature is turned off", async () => {
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ ...ON, notes: false, inventory: false }), FAM);
    try {
      const types = (await search(PARENT, "pancake")).map((r) => r.type);
      expect(types).not.toContain("note");
      expect(types).not.toContain("inventory");
      // The other household's flags are its own.
      expect((await search(OTHER, "pancake")).map((r) => r.type)).toEqual(expect.arrayContaining(["note", "inventory"]));
    } finally {
      d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify(ON), FAM);
    }
  });
});
