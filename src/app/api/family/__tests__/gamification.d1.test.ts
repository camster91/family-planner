// Points, streaks and the leaderboard as a family setting (#248), on the D1
// harness with the REAL feature gate, so the stored Family.features blob
// decides:
//   * only a parent can toggle `gamification` (teen/child 403);
//   * a new family is created with gamification OFF, a legacy blob without
//     the key reads as ON;
//   * with it off, the leaderboard (analytics) and rewards endpoints 403 for
//     every role, and the profile / chores APIs omit XP, level, streak and
//     chore points; with it on they behave as before;
//   * chore completion and verify still work with it off, and XP keeps
//     accruing in the background.

// The features route reads the session through next/headers (getServerActor).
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

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as features from "../features/route";

const FAMILY_A = "family-A";

describe("gamification setting (#248) — toggle", () => {
  const d1 = useD1();

  const storedFeatures = (familyId: string) =>
    JSON.parse(d1.get<{ features: string }>('SELECT features FROM "Family" WHERE id = ?', familyId)!.features);

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY_A,
      features: { gamification: true },
      members: [{ id: "parent-a", role: "parent" }, { id: "teen-a", role: "teen" }, { id: "child-a", role: "child" }],
    });
    d1.seed.household({ id: "family-B", features: { gamification: true }, members: [{ id: "parent-b", role: "parent" }] });
  });

  it.each([["teen-a"], ["child-a"]])("%s gets 403 and nothing is written", async (who) => {
    const before = snapshotRows(d1);
    mockSessionAs = who;
    for (const body of [{ key: "gamification", enabled: false }, { features: { gamification: false } }]) {
      const res = await features.PATCH(routeRequest("/api/family/features", { as: who, method: "PATCH", body }));
      expect(res.status).toBe(403);
    }
    expect(snapshotRows(d1)).toEqual(before);
    expect(storedFeatures(FAMILY_A)).toEqual({ gamification: true });
  });

  it("control: a parent's toggle is written to their own household only", async () => {
    mockSessionAs = "parent-a";
    const res = await features.PATCH(routeRequest("/api/family/features", { as: "parent-a", method: "PATCH", body: { key: "gamification", enabled: false } }));
    expect(res.status).toBe(200);
    expect(storedFeatures(FAMILY_A).gamification).toBe(false);
    expect(storedFeatures("family-B")).toEqual({ gamification: true });
  });
});
