// Two-household isolation for GET /api/activity (#102), on the D1 harness.

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { GET } from "../route";

describe("activity — two households", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: "family-A", members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("Activity", [
      { id: "act-a", family_id: "family-A", user_id: "parent-a", type: "chore_completed", title: "Dishes" },
      { id: "act-b", family_id: "family-B", user_id: "parent-b", type: "chore_completed", title: "FOREIGN dishes" },
    ]);
  });

  it("returns 401 without a session", async () => {
    const before = snapshotRows(d1);
    const res = await GET(routeRequest("/api/activity"));
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain("dishes");
    expect(snapshotRows(d1)).toEqual(before);
  });
});
// Authored only: opt-in paging retains the legacy member DTO/privacy policy.
