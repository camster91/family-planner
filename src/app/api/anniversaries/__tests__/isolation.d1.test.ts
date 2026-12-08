// Two-household isolation for /api/anniversaries and /api/anniversaries/[id]
// (#102), on the D1 harness.

import { params, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { GET, POST } from "../route";
import { PATCH, DELETE } from "../[id]/route";

const newDate = { name: "Gran", type: "birthday", date: "2026-12-01" };
const KEY = { "Idempotency-Key": "ann-401-key-0000000000000001" };

describe("anniversaries — two households", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: "family-A", features: { anniversaries: true }, members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", features: { anniversaries: true }, members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("Anniversary", { id: "ann-a", family_id: "family-A", name: "Home birthday", type: "birthday", date: new Date("2026-12-01T00:00:00Z"), created_by: "parent-a" });
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const before = snapshotRows(d1);
    const path = "/api/anniversaries";
    expect((await GET(routeRequest(path))).status).toBe(401);
    expect((await POST(routeRequest(path, { body: newDate, headers: KEY }))).status).toBe(401);
    expect((await PATCH(routeRequest(`${path}/ann-a`, { method: "PATCH", body: { name: "x" }, headers: KEY }), params({ id: "ann-a" }))).status).toBe(401);
    expect((await DELETE(routeRequest(`${path}/ann-a`, { method: "DELETE", headers: KEY }), params({ id: "ann-a" }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });
  // Legacy rows (created_by NULL, created before the column existed) cannot
  // prove ownership, so they stay parent-edit-only (docs/ROLE_AND_ISOLATION_MATRIX.md).
});
