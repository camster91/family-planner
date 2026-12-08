/**
 * List item delete on D1 (ported from the PostgreSQL
 * list-item-delete.integration.test.ts, retire-postgres step 3).
 *
 * The Postgres suite called `deleteHouseholdListItem(prisma, ...)`; on D1 both
 * DELETE /api/lists/items/[id] and the deprecated DELETE /api/lists/items/delete
 * go through `deletePersonListItem` -> `deleteD1ListItem`, so this drives the
 * real routes: another household's item is out of reach like a missing one.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { DELETE } from "@/app/api/lists/items/[id]/route";
import { DELETE as deprecatedDELETE } from "@/app/api/lists/items/delete/route";

const FAM_A = "lidint-family-a", FAM_B = "lidint-family-b";
const USER_A = "lidint-user-a", USER_B = "lidint-user-b", TEEN_A = "lidint-teen-a";

describe("list item delete on D1", () => {
  const d1 = useD1();
  const del = (as: string, id: string) => DELETE(routeRequest(`/api/lists/items/${id}`, { as, method: "DELETE" }), params({ id }));
  const exists = (id: string) => d1.count("ListItem", "id = ?", id) === 1;

  beforeEach(() => {
    d1.seed.household({ id: FAM_A, features: { lists: true }, members: [{ id: USER_A }, { id: TEEN_A, role: "teen" }] });
    d1.seed.household({ id: FAM_B, features: { lists: true }, members: [{ id: USER_B }] });
    d1.insert("List", [
      { id: "lidint-list-a", family_id: FAM_A, name: "Groceries", type: "grocery", created_by: USER_A },
      { id: "lidint-list-b", family_id: FAM_B, name: "Groceries", type: "grocery", created_by: USER_B },
    ]);
    d1.insert("ListItem", [
      { id: "lidint-item-a", list_id: "lidint-list-a", content: "Milk", added_by: USER_A },
      { id: "lidint-item-b", list_id: "lidint-list-b", content: "Bread", added_by: USER_B },
    ]);
  });

  it("another household's item and a missing one are both 404, and nothing is deleted", async () => {
    expect((await del(USER_A, "lidint-item-b")).status).toBe(404);
    expect((await del(USER_A, "lidint-no-such-item")).status).toBe(404);
    expect(exists("lidint-item-a") && exists("lidint-item-b")).toBe(true);
  });

  it("deletes the caller's household item once; a repeat is 404", async () => {
    const first = await del(USER_A, "lidint-item-a");
    expect(await json(first)).toEqual({ status: 200, body: { success: true } });
    expect(exists("lidint-item-a")).toBe(false);
    expect(exists("lidint-item-b")).toBe(true);
    expect((await del(USER_A, "lidint-item-a")).status).toBe(404);
  });

  it("only parents delete", async () => {
    expect((await del(TEEN_A, "lidint-item-a")).status).toBe(403);
    expect(exists("lidint-item-a")).toBe(true);
  });

  it("the deprecated route deletes through the same D1 path and keeps isolation", async () => {
    const req = (itemId: string) => routeRequest("/api/lists/items/delete", { as: USER_A, method: "DELETE", query: { itemId } });
    const foreign = await deprecatedDELETE(req("lidint-item-b"));
    expect(foreign.status).toBe(404);
    expect(foreign.headers.get("Deprecation")).toBeTruthy();
    expect(exists("lidint-item-b")).toBe(true);
    expect((await deprecatedDELETE(req("lidint-item-a"))).status).toBe(200);
    expect(exists("lidint-item-a")).toBe(false);
  });
});
