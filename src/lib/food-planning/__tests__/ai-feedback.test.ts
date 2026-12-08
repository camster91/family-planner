/** Authored/unrun. Signed intent, ownership, opt-in and one-decision semantics. */
jest.mock("../../auth", () => ({
  getJwtSecret: () => "synthetic-feedback-key",
}));
jest.mock("../../beta-metrics", () => ({
  recordBetaMetricInTransaction: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../ai-usage-gates", () => ({ isAiUsageReady: () => true }));
import type { PrismaClient } from "@prisma/client";
import {
  issueFoodAiFeedback,
  readFoodAiFeedback
} from "../ai-feedback";
import "../../beta-metrics";
import { foodAiFeedbackInput } from "../ai-contract";
import { actor, now } from "./recovery-fixture";
function setup(enabled = true) {
  let receipt: Record<string, unknown> | null = null;
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ beta_metrics_enabled: enabled }]),
    user: {
      findUnique: jest.fn().mockResolvedValue({
        family_id: actor.familyId,
        role: actor.role,
        token_version: actor.generation,
      }),
    },
    idempotencyRecord: {
      findFirst: jest.fn(async () => receipt),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        receipt = data;
        return data;
      }),
    },
  };
  const db = {
    $transaction: jest.fn(async (run: (value: unknown) => Promise<unknown>) =>
      run(tx),
    ),
  } as unknown as Pick<PrismaClient, "$transaction">;
  return { tx, db };
}
beforeEach(() => jest.useFakeTimers().setSystemTime(now));
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});
it("binds opaque tickets to person, household, role, generation and original feedback lease", () => {
  const ticket = issueFoodAiFeedback(actor);
  expect(ticket).not.toContain(actor.userId);
  expect(ticket).not.toContain(actor.familyId);
  expect(readFoodAiFeedback(ticket, actor).issued).toBe(+now);
  for (const changed of [
    { ...actor, familyId: "foreign" },
    { ...actor, userId: "other" },
    { ...actor, role: "teen" },
    { ...actor, generation: 1 },
  ])
    expect(() => readFoodAiFeedback(ticket, changed)).toThrow();
  expect(() => readFoodAiFeedback(ticket, actor, +now + 600000)).toThrow();
  expect(() => readFoodAiFeedback(ticket, actor, +now - 1)).toThrow();
  expect(
    foodAiFeedbackInput.safeParse({
      ticket,
      decision: "used",
      preference: "Do not collect this",
    }).success,
  ).toBe(false);
});
