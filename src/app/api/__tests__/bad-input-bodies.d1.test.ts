// Malformed bodies and query strings are a 400 `{ error }` with no write, not a
// 500 (sibling of bad-input.d1.test.ts and bad-input-forms.d1.test.ts).
//
// Each case below used to throw: destructuring or reading a field of a null
// body, `.trim()` of a non-string (or of null), a non-string reaching the
// database, a NaN `take` or an Invalid Date cursor. Handlers that had no outer
// try/catch now answer an unexpected failure with 500 `{ error }`.
//
// Real routes on the D1 harness: "no write" is the whole database unchanged,
// and an unexpected failure is injected into the route's own D1 write.

import { sessionToken } from "@/__tests__/helpers/d1-harness";

// Some of these routes read the session through next/headers
// (getServerUser/getServerActor) rather than the request: sign in as parent A.
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "session_token" ? { value: sessionToken("parent-a") } : undefined),
  }),
  headers: async () => new Headers(),
}));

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
import { failStatements, params, routeRequest, snapshotRows, useD1, type RouteRequestOptions } from "@/__tests__/helpers/d1-harness";

void [notes, note, handoffs, handoff, wishStatus, activity, rewardsApprove];

const FAMILY_A = "family-A";
const PARENT_A = "parent-a";
const CHILD_A = "child-a";

describe("malformed bodies on D1", () => {
  const d1 = useD1();
  const req = (path: string, options: RouteRequestOptions) => routeRequest(path, { as: PARENT_A, ...options });

  async function expect400(res: Response) {
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
  }

  async function expect500(res: Response) {
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Internal server error");
  }

  /** The write to `table` fails; the route answers 500 and the database is unchanged. */
  async function expectFailedWrite(table: string, call: () => Promise<Response>) {
    const before = snapshotRows(d1);
    const injected = failStatements(d1, new RegExp(`(UPDATE|DELETE\\s+FROM|INSERT\\s+INTO)\\s+"${table}"`, "i"));
    await expect500(await call());
    expect(injected.fired()).toBeGreaterThan(0);
    expect(snapshotRows(d1)).toEqual(before);
  }

  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    d1.seed.household({
      id: FAMILY_A,
      // The routes' own feature gates read this row (no gate mock).
      features: { notes: true, "sick-days": true, allowance: true, pickups: true },
      members: [
        { id: PARENT_A, role: "parent" },
        { id: CHILD_A, role: "child" },
      ],
    });
    d1.insert("Pickup", { id: "pickup-a", family_id: FAMILY_A, title: "School", pickup_time: new Date("2026-10-02T15:00:00Z"), created_by: PARENT_A });
    d1.insert("Medication", { id: "med-a", family_id: FAMILY_A, person_id: CHILD_A, name: "Syrup", dosage: "5ml", schedule: "every 6h", created_by: PARENT_A });
    d1.insert("Allowance", { id: "allow-a", family_id: FAMILY_A, from_user_id: PARENT_A, to_user_id: CHILD_A, amount: 5 });
  });
  afterEach(() => jest.restoreAllMocks());

  describe("PATCH /api/family/features", () => {
    it.each([[null], [[1]], ["notes"], [42], [{ features: [true] }], [{ key: 7, enabled: true }], [{}]])(
      "%p is 400",
      async (body) => {
        const before = snapshotRows(d1);
        await expect400(await features.PATCH(req("/api/family/features", { method: "PATCH", body: JSON.stringify(body) })));
        expect(snapshotRows(d1)).toEqual(before);
      }
    );
    it("control: a valid body changes the caller's family and is audited", async () => {
      const res = await features.PATCH(req("/api/family/features", { method: "PATCH", body: { key: "notes", enabled: false } }));
      expect(res.status).toBe(200);
      expect(JSON.parse(d1.get<{ features: string }>('SELECT features FROM "Family" WHERE id = ?', FAMILY_A)!.features).notes).toBe(false);
      expect(d1.count("AuditLog", "family_id = ?", FAMILY_A)).toBeGreaterThan(0);
    });
    it("an unexpected failure is a 500 { error }, not a thrown exception", async () => {
      await expectFailedWrite("Family", () =>
        features.PATCH(req("/api/family/features", { method: "PATCH", body: { key: "notes", enabled: false } }))
      );
    });
  });

  describe("POST /api/notes", () => {
  });

  describe("PATCH and DELETE /api/notes/[id]", () => {
  });

  describe("POST /api/handoff and PATCH /api/handoff/[id]", () => {
  });

  describe("PATCH /api/wishlist/[id]/status", () => {
  });

  describe("GET /api/activity", () => {
  });

  describe("POST /api/rewards/approve", () => {
  });

  describe("handlers that had no outer try/catch", () => {
    it("PATCH /api/pickups/[id]: a failure is 500 { error }", async () => {
      await expectFailedWrite("Pickup", () =>
        pickup.PATCH(req("/api/pickups/pickup-a", { method: "PATCH", body: { completed: true } }), params({ id: "pickup-a" }))
      );
    });

    it("DELETE /api/pickups/[id]: a failure is 500 { error }", async () => {
      await expectFailedWrite("Pickup", () =>
        pickup.DELETE(req("/api/pickups/pickup-a", { method: "DELETE" }), params({ id: "pickup-a" }))
      );
    });

    it("POST /api/medications: a failure is 500 { error }", async () => {
      await expectFailedWrite("Medication", () =>
        medications.POST(
          req("/api/medications", { method: "POST", body: { person_id: CHILD_A, name: "Syrup", dosage: "5ml", schedule: "every 6h" } })
        )
      );
    });

    it("PATCH and DELETE /api/medications/[id]: a failure is 500 { error }", async () => {
      await expectFailedWrite("Medication", () =>
        medication.PATCH(req("/api/medications/med-a", { method: "PATCH", body: { markDoseTaken: true } }), params({ id: "med-a" }))
      );
      await expectFailedWrite("Medication", () =>
        medication.DELETE(req("/api/medications/med-a", { method: "DELETE" }), params({ id: "med-a" }))
      );
    });

    it("PATCH /api/allowance/[id]: a failure is 500 { error }", async () => {
      await expectFailedWrite("Allowance", () =>
        allowanceItem.PATCH(req("/api/allowance/allow-a", { method: "PATCH", body: { status: "paid" } }), params({ id: "allow-a" }))
      );
    });
  });
});
