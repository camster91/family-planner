/** Authored source cases. Not PostgreSQL, migration, rendered or release proof. */
import type { Prisma } from "@prisma/client";
import { defaultFeatures } from "@/lib/features";
import {
  weeklyResetWindow,
  weeklyResetSummaryQuery,
} from "../weekly-reset-summary";

const scope = { weekStart: "2026-10-19", timeZone: "America/Toronto" };
const actor = {
  userId: "user-a",
  familyId: "family-a",
  role: "parent",
  emailVerified: true,
};
const now = new Date("2026-10-23T16:00:00Z");
function fixture() {
  const tx = {
    event: { findMany: jest.fn(async () => [] as unknown[]) },
    chore: { findMany: jest.fn(async () => [] as unknown[]) },
    pickup: { findMany: jest.fn(async () => [] as unknown[]) },
    handoff: { findMany: jest.fn(async () => [] as unknown[]) },
    familyMeal: { findMany: jest.fn(async () => [] as unknown[]) },
    mealPrepSession: { findMany: jest.fn(async () => [] as unknown[]) },
    mealBatchConsumption: {
      aggregate: jest.fn(async () => ({ _sum: { servings: 3 } })),
    },
    inventoryItem: { findMany: jest.fn(async () => [] as unknown[]) },
    listItem: {
      findMany: jest.fn(async () => [] as unknown[]),
      count: jest.fn(async () => 0),
    },
    $queryRaw: jest.fn(async () => []),
  };
  return { tx, db: tx as unknown as Prisma.TransactionClient };
}
it("rejects ambiguous/unknown step scopes and computes actual DST week instants", () => {
  expect(
    weeklyResetSummaryQuery.safeParse({ ...scope, step: "anything" }).success,
  ).toBe(false);
  expect(
    weeklyResetSummaryQuery.safeParse({
      ...scope,
      step: "meals",
      familyId: "foreign",
    }).success,
  ).toBe(false);
  const window = weeklyResetWindow({
    weekStart: "2026-10-26",
    timeZone: scope.timeZone,
  });
  expect(window.dateStart.toISOString()).toBe("2026-10-26T00:00:00.000Z");
  expect(window.dateEnd.toISOString()).toBe("2026-11-02T00:00:00.000Z");
  expect(window.instantEnd.getTime() - window.instantStart.getTime()).toBe(
    169 * 60 * 60 * 1000,
  );
});
