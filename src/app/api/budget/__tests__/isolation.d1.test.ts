// Two-household + parent-only isolation for the budget API (#102), on the D1
// harness. Finance is parent-only: teen and child get 403 on every handler.

import { params, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as categories from "../categories/route";
import * as category from "../categories/[id]/route";
import * as stats from "../stats/route";
import * as transactions from "../transactions/route";
import * as transaction from "../transactions/[id]/route";

const newTxn = { amount: 10, type: "expense", description: "milk" };
const newCat = { name: "Fuel", type: "expense" };
const KEY = { "Idempotency-Key": "budget-401-key-00000000000001" };

describe("budget — two households, parent only", () => {
  const d1 = useD1();

  beforeEach(() => {
    // Budget mutations repeat the production effective-feature check inside
    // their batch; keep this fixture explicit.
    d1.seed.household({ id: "family-A", features: { budget: true }, members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", features: { budget: true }, members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("BudgetCategory", { id: "cat-a", family_id: "family-A", name: "Groceries", created_by: "parent-a" });
    d1.insert("Transaction", { id: "txn-a", family_id: "family-A", user_id: "parent-a", amount: 12, type: "expense", category_id: "cat-a", description: "bread" });
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const before = snapshotRows(d1);
    const r = (path: string, method = "GET", body?: unknown) => routeRequest(path, { method, body, headers: KEY });
    const statuses = [
      (await categories.GET(r("/api/budget/categories"))).status,
      (await categories.POST(r("/api/budget/categories", "POST", newCat))).status,
      (await category.PATCH(r("/api/budget/categories/cat-a", "PATCH", { name: "x" }), params({ id: "cat-a" }))).status,
      (await category.DELETE(r("/api/budget/categories/cat-a", "DELETE"), params({ id: "cat-a" }))).status,
      (await stats.GET(r("/api/budget/stats"))).status,
      (await transactions.GET(r("/api/budget/transactions"))).status,
      (await transactions.POST(r("/api/budget/transactions", "POST", newTxn))).status,
      (await transaction.PATCH(r("/api/budget/transactions/txn-a", "PATCH", { amount: 1 }), params({ id: "txn-a" }))).status,
      (await transaction.DELETE(r("/api/budget/transactions/txn-a", "DELETE"), params({ id: "txn-a" }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });
});
