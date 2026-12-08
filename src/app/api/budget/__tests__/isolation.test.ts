// Two-household + parent-only isolation for the budget API (#102).
// Finance is parent-only: teen and child get 403 on every handler.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as categories from "../categories/route";
import * as category from "../categories/[id]/route";
import * as stats from "../stats/route";
import * as transactions from "../transactions/route";
import * as transaction from "../transactions/[id]/route";
import { db, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

const newTxn = { amount: 10, type: "expense", description: "milk" };
const newCat = { name: "Fuel", type: "expense" };

describe("budget — two households, parent only", () => {
  beforeEach(() => {
    db.reset();
    // Budget mutations repeat the production effective-feature check inside
    // their transaction; keep this fixture explicit instead of relying on a
    // null feature blob or a mocked outer gate.
    db.find("family", "family-A")!.features = { budget: true };
    db.find("family", "family-B")!.features = { budget: true };
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const statuses = [
      (await categories.GET(req())).status,
      (await categories.POST(req({ body: newCat }))).status,
      (await category.PATCH(req({ body: { name: "x" } }), params({ id: "cat-a" }))).status,
      (await category.DELETE(req(), params({ id: "cat-a" }))).status,
      (await stats.GET(req())).status,
      (await transactions.GET(req())).status,
      (await transactions.POST(req({ body: newTxn }))).status,
      (await transaction.PATCH(req({ body: { amount: 1 } }), params({ id: "txn-a" }))).status,
      (await transaction.DELETE(req(), params({ id: "txn-a" }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(db.writes).toHaveLength(0);
  });
});
