// Two-household isolation for /api/lists and its item routes (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as lists from "../route";
import { POST as createList } from "../create/route";
import { GET as getItems } from "../items/route";
import { POST as createItem } from "../items/create/route";
import { PATCH as updateItem } from "../items/update/route";
import { DELETE as deleteItem } from "../items/delete/route";
import { db, req, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("lists — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const statuses = [
      (await lists.GET(req())).status,
      (await lists.DELETE(req({ body: { listId: "list-a" } }))).status,
      (await createList(req({ body: { name: "x", type: "grocery" } }))).status,
      (await getItems(req({ query: { listId: "list-a" } }))).status,
      (await createItem(req({ body: { listId: "list-a", content: "eggs" } }))).status,
      (await updateItem(req({ body: { itemId: "item-a", checked: true } }))).status,
      (await deleteItem(req({ query: { itemId: "item-a" } }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(db.writes).toHaveLength(0);
  });
});
