// Two-household isolation for /api/rewards, /claim and /approve (#102) on
// D1. Rewards (and Points & streaks, which it requires) are on for both
// households through the real gate, so a 401 here is the session check.
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as rewards from "../route";
import { POST as claim } from "../claim/route";
import { POST as approve } from "../approve/route";

const FAM = "rwdd1-family";
const FAM2 = "rwdd1-family-2";
const PARENT = "rwdd1-parent";
const OTHER = "rwdd1-other";
const REWARD = "rwdd1-reward";

const REWARD_NOTIFICATION_ENV = [
  "NOTIFICATION_EVENT_ADMISSION_ENABLED",
  "REWARD_CREATE_NOTIFICATION_EVENTS_ENABLED",
  "REWARD_CREATE_NOTIFICATION_DISPATCH_MS",
  "REWARD_CLAIM_NOTIFICATION_EVENTS_ENABLED",
  "REWARD_CLAIM_NOTIFICATION_DISPATCH_MS",
  "REWARD_APPROVAL_NOTIFICATION_EVENTS_ENABLED",
  "REWARD_APPROVAL_NOTIFICATION_DISPATCH_MS",
] as const;
let previousRewardNotificationEnv: Partial<Record<(typeof REWARD_NOTIFICATION_ENV)[number], string | undefined>>;

// These tests cover the legacy reward routes. Keep the opt-in notification
// event cohort disabled even when another suite leaves process flags behind.
beforeEach(() => {
  previousRewardNotificationEnv = Object.fromEntries(REWARD_NOTIFICATION_ENV.map((key) => [key, process.env[key]]));
  for (const key of REWARD_NOTIFICATION_ENV) process.env[key] = "0";
});

afterEach(() => {
  for (const key of REWARD_NOTIFICATION_ENV) {
    const value = previousRewardNotificationEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("rewards — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    const features = { gamification: true, rewards: true };
    d1.seed.household({ id: FAM, features, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Reward", [
      { id: REWARD, family_id: FAM, name: "Home ice cream", cost: 5, created_by: PARENT },
      { id: "rwdd1-reward-2", family_id: FAM2, name: "FOREIGN ice cream", cost: 5, created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const statuses = [
      (await rewards.GET(routeRequest("/api/rewards"))).status,
      (await rewards.POST(routeRequest("/api/rewards", { body: { name: "x", cost: 5 } }))).status,
      (await rewards.PATCH(routeRequest("/api/rewards", { method: "PATCH", body: { rewardId: REWARD, cost: 1 } }))).status,
      (await claim(routeRequest("/api/rewards/claim", { body: { rewardId: REWARD } }))).status,
      (await approve(routeRequest("/api/rewards/approve", { body: { rewardId: REWARD } }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's rewards", async () => {
    const res = await rewards.GET(routeRequest("/api/rewards", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home ice cream");
    expect(text).not.toContain("FOREIGN");
  });
});
