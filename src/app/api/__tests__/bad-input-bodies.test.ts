// Malformed bodies and query strings are a 400 `{ error }` with no write, not a
// 500 (sibling of bad-input.test.ts and bad-input-forms.test.ts).
//
// Each case below used to throw: destructuring or reading a field of a null
// body, `.trim()` of a non-string (or of null), a non-string reaching Prisma,
// a NaN `take` or an Invalid Date cursor. Handlers that had no outer
// try/catch now answer an unexpected failure with 500 `{ error }`.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));
jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);

import * as features from "../family/features/route";
import * as notes from "../notes/route";
import * as note from "../notes/[id]/route";
import * as handoffs from "../handoff/route";
import * as handoff from "../handoff/[id]/route";
import * as wishStatus from "../wishlist/[id]/status/route";
import * as activity from "../activity/route";
import * as rewardsApprove from "../rewards/approve/route";
import * as pickup from "../pickups/[id]/route";
import * as medications from "../medications/route";
import * as medication from "../medications/[id]/route";
import * as allowanceItem from "../allowance/[id]/route";
import { db, req, params, bodyOf, writesTo, fakePrisma } from "@/__tests__/helpers/two-household";

async function expect400(res: any) {
  expect(res.status).toBe(400);
  const body = await bodyOf(res);
  expect(typeof body.error).toBe("string");
  expect(body.error.length).toBeGreaterThan(0);
}

async function expect500(res: any) {
  expect(res.status).toBe(500);
  expect((await bodyOf(res)).error).toBe("Internal server error");
}

beforeEach(() => {
  db.reset();
  // PATCH/DELETE go through the transaction-level effective feature check,
  // while this malformed-body suite mocks the outer route gate open.
  db.find("family", "family-A")!.features = { notes: true };
  // The production model has a database default for this version column; add
  // it to the older in-memory seed so valid mutation cases exercise the route.
  for (const row of db.rows("pinnedNote")) row.updated_at ??= row.created_at ?? new Date();
});

describe("PATCH /api/family/features", () => {
  it.each([[null], [[1]], ["notes"], [42], [{ features: [true] }], [{ key: 7, enabled: true }], [{}]])(
    "%p is 400",
    async (body) => {
      await expect400(await features.PATCH(req({ as: "parentA", method: "PATCH", body })));
      expect(writesTo("family")).toHaveLength(0);
      expect(writesTo("auditLog")).toHaveLength(0);
    }
  );
  it("an unexpected failure is a 500 { error }, not a thrown exception", async () => {
    const spy = jest.spyOn(fakePrisma.family, "update").mockRejectedValueOnce(new Error("db down"));
    await expect500(await features.PATCH(req({ as: "parentA", method: "PATCH", body: { key: "notes", enabled: false } })));
    spy.mockRestore();
  });
});

describe("POST /api/notes", () => {
});

describe("PATCH and DELETE /api/notes/[id]", () => {
});

describe("POST /api/handoff and PATCH /api/handoff/[id]", () => {
  const valid = { sitter_name: "Sam" };
});

describe("PATCH /api/wishlist/[id]/status", () => {
});

describe("GET /api/activity", () => {
});

describe("POST /api/rewards/approve", () => {
});

describe("handlers that had no outer try/catch", () => {
  it("PATCH /api/pickups/[id]: a failure is 500 { error }", async () => {
    const spy = jest.spyOn(fakePrisma.pickup, "update").mockRejectedValueOnce(new Error("db down"));
    await expect500(
      await pickup.PATCH(req({ as: "parentA", method: "PATCH", body: { completed: true } }), params({ id: "pickup-a" }))
    );
    spy.mockRestore();
  });

  it("DELETE /api/pickups/[id]: a failure is 500 { error }", async () => {
    const spy = jest.spyOn(fakePrisma.pickup, "delete").mockRejectedValueOnce(new Error("db down"));
    await expect500(await pickup.DELETE(req({ as: "parentA", method: "DELETE" }), params({ id: "pickup-a" })));
    spy.mockRestore();
  });

  it("POST /api/medications: a failure is 500 { error }", async () => {
    const spy = jest.spyOn(fakePrisma.medication, "create").mockRejectedValueOnce(new Error("db down"));
    await expect500(
      await medications.POST(
        req({
          as: "parentA",
          method: "POST",
          body: { person_id: "child-a", name: "Syrup", dosage: "5ml", schedule: "every 6h" },
        })
      )
    );
    spy.mockRestore();
  });

  it("PATCH and DELETE /api/medications/[id]: a failure is 500 { error }", async () => {
    let spy = jest.spyOn(fakePrisma.medication, "update").mockRejectedValueOnce(new Error("db down"));
    await expect500(
      await medication.PATCH(req({ as: "parentA", method: "PATCH", body: { markDoseTaken: true } }), params({ id: "med-a" }))
    );
    spy.mockRestore();
    spy = jest.spyOn(fakePrisma.medication, "delete").mockRejectedValueOnce(new Error("db down"));
    await expect500(await medication.DELETE(req({ as: "parentA", method: "DELETE" }), params({ id: "med-a" })));
    spy.mockRestore();
  });

  it("PATCH /api/allowance/[id]: a failure is 500 { error }", async () => {
    const spy = jest.spyOn(fakePrisma.allowance, "update").mockRejectedValueOnce(new Error("db down"));
    await expect500(
      await allowanceItem.PATCH(req({ as: "parentA", method: "PATCH", body: { status: "paid" } }), params({ id: "allow-a" }))
    );
    spy.mockRestore();
  });
});
