// Household membership boundaries (#102) on the D1 harness: joining by emailed
// invite token or invite code, and the public invite preview. A token only
// ever binds its own household, only for the invited email, and never moves
// someone who already belongs to a family.

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashInviteToken } from "@/lib/family-invite";
import { POST as join } from "../join/route";

const TOKEN_B = "b".repeat(64);

describe("family membership — two households", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: "family-A", members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
    d1.seed.user({ id: "loner", role: "parent", family_id: null });
    d1.insert("FamilyInvite", {
      id: "invite-b", family_id: "family-B", email: "loner@example.test", role: "teen", token_hash: hashInviteToken(TOKEN_B),
      expires_at: new Date(Date.now() + 86_400_000), created_by: "parent-b",
    });
  });

  it("join returns 401 without a session", async () => {
    const before = snapshotRows(d1);
    expect((await join(routeRequest("/api/family/join", { body: { token: TOKEN_B } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
    expect(d1.get('SELECT accepted_at FROM "FamilyInvite" WHERE id = ?', "invite-b")).toEqual({ accepted_at: null });
  });
});
