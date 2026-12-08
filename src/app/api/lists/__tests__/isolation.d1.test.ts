// Two-household isolation for /api/lists (#102) on D1. An unauthenticated
// call on every handler is a 401 and leaves every table unchanged.
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as lists from "../route";
import { POST as createList } from "../create/route";
import { GET as getItems } from "../items/route";
import { POST as createItem } from "../items/create/route";
import { PATCH as updateItem } from "../items/update/route";
import { DELETE as deleteItem } from "../items/delete/route";

const FAM = "listd1-family";
const FAM2 = "listd1-family-2";
const PARENT = "listd1-parent";
const OTHER = "listd1-other";
const LIST = "listd1-list";
const ITEM = "listd1-item";

describe("lists — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { lists: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("List", [
      { id: LIST, family_id: FAM, name: "Home groceries", type: "grocery", created_by: PARENT },
      { id: "listd1-list-2", family_id: FAM2, name: "FOREIGN groceries", type: "grocery", created_by: OTHER },
    ]);
    d1.insert("ListItem", [
      { id: ITEM, list_id: LIST, content: "Home milk", added_by: PARENT },
      { id: "listd1-item-2", list_id: "listd1-list-2", content: "FOREIGN milk", added_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const statuses = [
      (await lists.GET(routeRequest("/api/lists"))).status,
      (await lists.DELETE(routeRequest("/api/lists", { method: "DELETE", body: { listId: LIST } }))).status,
      (await createList(routeRequest("/api/lists/create", { body: { name: "x", type: "grocery" } }))).status,
      (await getItems(routeRequest("/api/lists/items", { query: { listId: LIST } }))).status,
      (await createItem(routeRequest("/api/lists/items/create", { body: { listId: LIST, content: "eggs" } }))).status,
      (await updateItem(routeRequest("/api/lists/items/update", { method: "PATCH", body: { itemId: ITEM, checked: true } }))).status,
      (await deleteItem(routeRequest("/api/lists/items/delete", { method: "DELETE", query: { itemId: ITEM } }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's lists", async () => {
    const res = await lists.GET(routeRequest("/api/lists", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home groceries");
    expect(text).not.toContain("FOREIGN");
  });
});
