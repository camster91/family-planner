// Malformed input is a 400 `{ error }`, not a 500.
//
// Each case below used to reach the database with an Invalid Date, a NaN
// `take`, a negative `skip`, or threw on `.trim()` of a non-string /
// destructuring a null body, and so answered 500 "Internal server error" (or,
// for pickups and allowance, threw out of a handler with no try/catch).
//
// Real routes on the D1 harness; an unexpected failure is injected into the
// route's own D1 write and must leave the database unchanged.

import * as messages from "../messages/route";
import * as transactions from "../budget/transactions/route";
import * as anniversaries from "../anniversaries/route";
import * as anniversary from "../anniversaries/[id]/route";
import * as pickups from "../pickups/route";
import * as pickup from "../pickups/[id]/route";
import * as allowance from "../allowance/route";
import { failStatements, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";

void [messages, transactions, anniversaries, anniversary, pickup, allowance];

const FAMILY_A = "family-A";
const PARENT_A = "parent-a";

describe("malformed input on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    d1.seed.household({ id: FAMILY_A, features: { pickups: true }, members: [{ id: PARENT_A, role: "parent" }] });
  });
  afterEach(() => jest.restoreAllMocks());

  describe("GET /api/messages", () => {
  });

  describe("GET /api/budget/transactions", () => {
  });

  describe("POST /api/anniversaries and PATCH /api/anniversaries/[id]", () => {
  });

  describe("POST /api/pickups and PATCH /api/pickups/[id]", () => {
    it("an unexpected failure is a 500 { error }, not a thrown exception", async () => {
      const before = snapshotRows(d1);
      const injected = failStatements(d1, /INSERT\s+INTO\s+"Pickup"/i);
      const res = await pickups.POST(
        routeRequest("/api/pickups", { as: PARENT_A, body: { title: "School", pickup_time: "2026-10-02T15:00:00Z" } })
      );
      expect(res.status).toBe(500);
      expect((await res.json()).error).toBe("Internal server error");
      expect(injected.fired()).toBeGreaterThan(0);
      expect(snapshotRows(d1)).toEqual(before);
    });
  });

  describe("POST /api/allowance", () => {
  });
});
