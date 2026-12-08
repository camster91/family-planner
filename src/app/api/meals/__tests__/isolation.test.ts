// Two-household isolation for /api/meals and /api/meals/[id] (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as meals from "../route";
import * as meal from "../[id]/route";
import { db, req, writesTo, expectDenied, expectNoForeignData, FAMILY_A } from "@/__tests__/helpers/two-household";

const today = new Date().toISOString().slice(0, 10);
const newMeal = { date: today, meal_type: "lunch", recipe_name: "Soup" };

describe("meals — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await meals.GET(req())).status).toBe(401);
    expect((await meals.POST(req({ body: newMeal }))).status).toBe(401);
    expect((await meal.GET(req({ query: { id: "meal-a" } }))).status).toBe(401);
    expect((await meal.PATCH(req({ body: { id: "meal-a", notes: "x" } }))).status).toBe(401);
    expect((await meal.DELETE(req({ query: { id: "meal-a" } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});
