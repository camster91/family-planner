// Two-household isolation for GET /api/medications and /api/medications/[id]
// (#102) on D1. POST is covered by route.test.ts. An unauthenticated call is
// a 401 and leaves every table unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";

// These routes read the session through next/headers (getServerActor): the
// cookie store carries a real signed token for `mockSessionAs`.
let mockSessionAs: string | null = null;
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "session_token" && mockSessionAs
        ? { value: require("@/__tests__/helpers/d1-harness").sessionToken(mockSessionAs) }
        : undefined,
  }),
  headers: async () => new Headers(),
}));

import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { GET } from "../route";
import * as medication from "../[id]/route";

const FAM = "medd1-family";
const FAM2 = "medd1-family-2";
const PARENT = "medd1-parent";
const CHILD = "medd1-child";
const OTHER = "medd1-other";
const MED = "medd1-med";

describe("medications — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    mockSessionAs = null;
    d1.seed.household({ id: FAM, features: { "sick-days": true }, members: [{ id: PARENT, role: "parent" }, { id: CHILD, role: "child" }] });
    d1.seed.household({ id: FAM2, features: { "sick-days": true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Medication", [
      { id: MED, family_id: FAM, person_id: CHILD, name: "Home syrup", dosage: "5ml", schedule: "every 6h", created_by: PARENT },
      { id: "medd1-med-2", family_id: FAM2, person_id: OTHER, name: "FOREIGN syrup", dosage: "5ml", schedule: "every 6h", created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/medications/${MED}`;
    expect((await GET(routeRequest("/api/medications"))).status).toBe(401);
    expect((await medication.PATCH(routeRequest(path, { method: "PATCH", body: { markDoseTaken: true } }), params({ id: MED }))).status).toBe(401);
    expect((await medication.DELETE(routeRequest(path, { method: "DELETE" }), params({ id: MED }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's medications", async () => {
    mockSessionAs = PARENT;
    const res = await GET(routeRequest("/api/medications", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home syrup");
    expect(text).not.toContain("FOREIGN");
  });
});
