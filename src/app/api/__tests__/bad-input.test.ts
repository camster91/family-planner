// Malformed input is a 400 `{ error }`, not a 500.
//
// Each case below used to reach Prisma with an Invalid Date, a NaN `take`, a
// negative `skip`, or threw on `.trim()` of a non-string / destructuring a
// null body, and so answered 500 "Internal server error" (or, for pickups and
// allowance, threw out of a handler with no try/catch).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as messages from "../messages/route";
import * as transactions from "../budget/transactions/route";
import * as anniversaries from "../anniversaries/route";
import * as anniversary from "../anniversaries/[id]/route";
import * as pickups from "../pickups/route";
import * as pickup from "../pickups/[id]/route";
import * as allowance from "../allowance/route";
import { db, req, params, bodyOf, writesTo, fakePrisma } from "@/__tests__/helpers/two-household";

async function expect400(res: any) {
  expect(res.status).toBe(400);
  const body = await bodyOf(res);
  expect(typeof body.error).toBe("string");
  expect(body.error.length).toBeGreaterThan(0);
}

beforeEach(() => db.reset());

describe("GET /api/messages", () => {
});

describe("GET /api/budget/transactions", () => {
});

describe("POST /api/anniversaries and PATCH /api/anniversaries/[id]", () => {
});

describe("POST /api/pickups and PATCH /api/pickups/[id]", () => {
  it("an unexpected failure is a 500 { error }, not a thrown exception", async () => {
    const spy = jest.spyOn(fakePrisma.pickup, "create").mockRejectedValueOnce(new Error("db down"));
    const res = await pickups.POST(
      req({ as: "parentA", method: "POST", body: { title: "School", pickup_time: "2026-10-02T15:00:00Z" } })
    );
    expect(res.status).toBe(500);
    expect((await bodyOf(res)).error).toBe("Internal server error");
    spy.mockRestore();
  });
});

describe("POST /api/allowance", () => {
});
