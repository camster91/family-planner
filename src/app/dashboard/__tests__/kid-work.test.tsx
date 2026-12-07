import * as React from "react";
import DashboardPage from "../page";

const findMany = jest.fn();
const rewardFindMany = jest.fn(async (_args?: unknown) => []);
let mockGamification = false;
jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: jest.fn(async () => ({
        id: "kid",
        name: "Casey",
        role: "teen",
        family_id: "home",
        xp: 20,
        level: 1,
        family: { features: { gamification: mockGamification, rewards: true } },
      })),
    },
    chore: { findMany: (...args: unknown[]) => findMany(...args) },
    event: { findMany: jest.fn(async () => []) },
    reward: { findMany: (args: unknown) => rewardFindMany(args) },
  },
}));
jest.mock("@/lib/supabase/server", () => ({
  getServerActor: async () => ({ id: "kid", role: "teen", family_id: "home", tokenVersion: 0 }),
}));
jest.mock("next/server", () => ({ after: jest.fn() }));
jest.mock("next/navigation", () => ({ redirect: jest.fn() }));
jest.mock("@/lib/calendar-import/sync", () => ({
  refreshStaleSubscriptions: jest.fn(),
}));

it.each([
  [60, false],
  [61, true],
] as const)(
  "reports the near-day window cap for %s rows without widening household access",
  async (count, limited) => {
    findMany.mockReset();
    rewardFindMany.mockClear();
    mockGamification = true;
    const near = Array.from({ length: count }, (_, i) => ({
      id: `near${i}`,
      due_date: new Date("2026-10-06"),
      status: "pending",
      points: 10,
      routine_series_config: { title: "PRIVATE_FUTURE_DEFINITION" },
    }));
    findMany.mockResolvedValueOnce(near).mockResolvedValueOnce([]);
    const result = (await DashboardPage()) as React.ReactElement<Record<string, any>>;
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: { family_id: "home", assigned_to: "kid" },
      take: 61,
    });
    expect(result.props.chores).toHaveLength(60);
    expect(JSON.stringify(result.props.chores)).not.toContain("PRIVATE_FUTURE_DEFINITION");
    expect(result.props.workPreviewLimited).toBe(limited);
    expect(rewardFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { family_id: "home", status: "available", is_active: true },
      }),
    );
  },
);

it("loads a bounded own catch-up preview with explicit truncation rather than silently dropping work", async () => {
  findMany.mockReset();
  rewardFindMany.mockClear();
  mockGamification = false;
  jest.useFakeTimers().setSystemTime(new Date("2026-10-06T12:00:00Z"));
  try {
    const old = Array.from({ length: 61 }, (_, i) => ({
      id: `old${i}`,
      title: "Earlier task",
      due_date: new Date("2026-10-01"),
      status: "pending",
      points: 10,
      verified_notes: "Try again",
    }));
    findMany.mockResolvedValueOnce([]).mockResolvedValueOnce(old);
    const result = (await DashboardPage()) as React.ReactElement<Record<string, any>>;
    expect(findMany.mock.calls[1][0]).toMatchObject({
      where: {
        family_id: "home",
        assigned_to: "kid",
        status: { in: ["pending", "in_progress", "overdue"] },
      },
      take: 61,
    });
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      family_id: "home",
      assigned_to: "kid",
    });
    expect(result.props.chores).toHaveLength(60);
    expect(result.props.workPreviewLimited).toBe(true);
    expect(result.props.chores[0]).not.toHaveProperty("points");
    expect(result.props.chores[0].verified_notes).toBe("Try again");
    expect(result.props.rewards).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

it("reads only the viewer's own waiting chores and own claimed rewards, in their household (owner review 2026-11-19)", async () => {
  findMany.mockReset();
  rewardFindMany.mockReset();
  mockGamification = true;
  jest.useFakeTimers().setSystemTime(new Date("2026-10-06T12:00:00Z"));
  try {
    findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "waiting1",
          title: "Rake leaves",
          due_date: new Date("2026-10-01"),
          status: "completed",
          points: 20,
        },
      ]);
    rewardFindMany
      .mockResolvedValueOnce([
        { id: "r-free", name: "Movie", cost: 10, status: "available" },
      ] as never)
      .mockResolvedValueOnce([
        { id: "r-mine", name: "Pizza", cost: 40, status: "claimed" },
      ] as never);
    const result = (await DashboardPage()) as React.ReactElement<Record<string, any>>;

    expect(findMany.mock.calls[2][0]).toMatchObject({
      where: {
        family_id: "home",
        assigned_to: "kid",
        status: "completed",
        due_date: { lt: new Date("2026-10-05T00:00:00.000Z") },
      },
      take: 10,
    });
    expect(rewardFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { family_id: "home", status: "claimed", claimed_by: "kid" },
        take: 5,
      }),
    );
    // Never another member's claim or another household's rewards.
    for (const [args] of rewardFindMany.mock.calls as unknown as [
      { where: Record<string, unknown> },
    ][]) {
      expect(args.where.family_id).toBe("home");
      if (args.where.status === "claimed")
        expect(args.where.claimed_by).toBe("kid");
    }
    expect(result.props.chores.map((c: { id: string }) => c.id)).toEqual([
      "waiting1",
    ]);
    expect(result.props.rewards.map((r: { id: string; status: string }) => [r.id, r.status])).toEqual([
      ["r-free", "available"],
      ["r-mine", "claimed"],
    ]);
  } finally {
    jest.useRealTimers();
  }
});
