// Two-household + role isolation for /api/handoff, /api/handoff/[id] and
// /api/handoff/[id]/regenerate-token (#102) on D1. The public share view has
// its own test under share/[token].
//
// An unauthenticated call on every handler is a 401 and leaves every table
// (including the share token) unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as handoffs from "../route";
import * as handoff from "../[id]/route";
import { POST as regenerate } from "../[id]/regenerate-token/route";

const FAM = "hod1-family";
const FAM2 = "hod1-family-2";
const PARENT = "hod1-parent";
const OTHER = "hod1-other";
const HANDOFF = "hod1-handoff";

describe("handoff — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { handoff: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { handoff: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Handoff", [
      { id: HANDOFF, family_id: FAM, sitter_name: "Sam", share_token: ["hod1", "token", "a"].join("-"), created_by: PARENT },
      { id: "hod1-handoff-2", family_id: FAM2, sitter_name: "FOREIGN sitter", share_token: ["hod1", "token", "b"].join("-"), created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/handoff/${HANDOFF}`;
    const statuses = [
      (await handoffs.GET(routeRequest("/api/handoff"))).status,
      (await handoffs.POST(routeRequest("/api/handoff", { body: { sitter_name: "Sam" } }))).status,
      (await handoff.PATCH(routeRequest(path, { method: "PATCH", body: { sitter_name: "x" } }), params({ id: HANDOFF }))).status,
      (await handoff.DELETE(routeRequest(path, { method: "DELETE" }), params({ id: HANDOFF }))).status,
      (await regenerate(routeRequest(`${path}/regenerate-token`, { method: "POST" }), params({ id: HANDOFF }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's handoffs", async () => {
    const res = await handoffs.GET(routeRequest("/api/handoff", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Sam");
    expect(text).not.toContain("FOREIGN");
  });
});
