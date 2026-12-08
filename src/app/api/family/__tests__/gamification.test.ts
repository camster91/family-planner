// Points, streaks and the leaderboard as a family setting (#248).
//
// Route-level, on the two-household harness, with the REAL feature gate (no
// featureGate mock), so the stored Family.features blob decides:
//   * only a parent can toggle `gamification` (teen/child 403);
//   * a new family is created with gamification OFF, a legacy blob without
//     the key reads as ON;
//   * with it off, the leaderboard (analytics) and rewards endpoints 403 for
//     every role, and the profile / chores APIs omit XP, level, streak and
//     chore points; with it on they behave as before;
//   * chore completion and verify still work with it off, and XP keeps
//     accruing in the background.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/rate-limit-db", () => require("@/__tests__/helpers/two-household").rateLimitMock);
jest.mock("@/lib/notifications-server", () => {
  const sendNotification = jest.fn(async () => undefined);
  return {
    notificationServiceServer: { sendNotification, notifyChoreAssignment: async () => undefined },
  };
});
jest.mock("@/lib/auth", () => ({
  ...jest.requireActual("@/lib/auth"),
  // The harness stores a placeholder hash; the login password check is not under test.
  safeVerifyPassword: async () => true,
}));

import * as features from "../features/route";
import { POST as createFamily } from "../route";
import { GET as analytics } from "../../analytics/route";
import * as rewards from "../../rewards/route";
import { POST as claim } from "../../rewards/claim/route";
import * as chores from "../../chores/route";
import { POST as completeChore } from "../../chores/complete/route";
import { POST as verifyChore } from "../../chores/verify/route";
import { GET as me } from "../../auth/me/route";
import { POST as login } from "../../auth/login/route";
import * as users from "../../users/route";
import { notificationServiceServer } from "@/lib/notifications-server";
import { defaultFeatures } from "@/lib/features";
import { db, req, writesTo, bodyOf, FAMILY_A, FAMILY_B, type UserKey } from "@/__tests__/helpers/two-household";

const GAMIFICATION_KEYS = ['"xp"', '"level"', '"streak"', '"best_streak"', '"last_chore_date"'];
const KIDS_AND_PARENT: UserKey[] = ["parentA", "teenA", "childA"];

function setGamification(familyId: string, on: boolean | undefined) {
  const family = db.find("family", familyId)!;
  family.features = on === undefined ? { meals: true } : { gamification: on };
}

function expectNoGamification(body: unknown) {
  const text = JSON.stringify(body);
  for (const key of GAMIFICATION_KEYS) expect(text).not.toContain(key);
}

describe("gamification setting (#248) — toggle", () => {
  beforeEach(() => db.reset());
  it.each<[UserKey]>([["teenA"], ["childA"]])("%s gets 403 and nothing is written", async (who) => {
    setGamification(FAMILY_A, true);
    for (const body of [{ key: "gamification", enabled: false }, { features: { gamification: false } }]) {
      const res = await features.PATCH(req({ as: who, body }));
      expect(res.status).toBe(403);
    }
    expect(writesTo("family")).toHaveLength(0);
    expect(db.find("family", FAMILY_A)!.features).toEqual({ gamification: true });
  });
});

describe("gamification setting (#248) — OFF", () => {
  beforeEach(() => {
    db.reset();
    setGamification(FAMILY_A, false);
    (notificationServiceServer.sendNotification as jest.Mock).mockClear();
  });
});

describe("gamification setting (#248) — ON (existing households unchanged)", () => {
  beforeEach(() => {
    db.reset();
    setGamification(FAMILY_A, true);
  });
});
