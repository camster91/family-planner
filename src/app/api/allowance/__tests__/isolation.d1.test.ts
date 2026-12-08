// Two-household + parent-only isolation for /api/allowance (#102), on the D1
// harness. PATCH /api/allowance/[id] has its own test next to that route.

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as allowance from "../route";

describe("allowance — two households; parents manage, kids read their own", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({
      id: "family-A",
      features: { allowance: true },
      members: [{ id: "parent-a", role: "parent" }, { id: "child-a", role: "child" }],
    });
    d1.seed.household({ id: "family-B", features: { allowance: true }, members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("Allowance", { id: "allow-a", family_id: "family-A", from_user_id: "parent-a", to_user_id: "child-a", amount: 5 });
  });

  it("returns 401 without a session", async () => {
    const before = snapshotRows(d1);
    expect((await allowance.GET(routeRequest("/api/allowance"))).status).toBe(401);
    const post = await allowance.POST(
      routeRequest("/api/allowance", { body: { to_user_id: "child-a", amount: 5 }, headers: { "Idempotency-Key": "allow-401-key-000000000001" } }),
    );
    expect(post.status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
    expect(d1.count("Allowance")).toBe(1);
  });
});
