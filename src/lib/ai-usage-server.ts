import { isAiUsageReady, isAiUsageAdopted } from "./ai-usage-gates";
import type { Prisma } from "@prisma/client";
import { type CaptureConfig } from "./capture";
import {
  type AiUsagePolicy
} from "./ai-usage-contract";
import { AiUsageError } from "./ai-usage-errors";
import { aiConfigHash } from "./ai-usage-hash";
import type { D1Store } from "./cloudflare/database";
import {
  createD1AiUsageJob,
  saveD1AiUsagePolicy,
} from "./cloudflare/ai-usage";
export { AiUsageError } from "./ai-usage-errors";
export { aiConfigHash } from "./ai-usage-hash";
type Tx = Prisma.TransactionClient;
type Raw = Pick<Tx, "$queryRaw" | "$executeRaw">;
export type AiUsageActor = {
  userId: string;
  familyId: string;
  generation: number;
  role?: string;
};
export type AiUsageJob = ReturnType<typeof createAiUsageJob>;
export { isAiUsageReady, isAiUsageAdopted } from "./ai-usage-gates";
function isD1UsageDb(value: unknown): value is D1Store {
  return Boolean(
    value &&
    typeof (value as D1Store).prepare === "function" &&
    typeof (value as D1Store).withSession === "function",
  );
}

export function aiUtcWindow(now: Date) {
  if (!Number.isFinite(now.getTime()))
    throw new AiUsageError("AI_USAGE_UNAVAILABLE");
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  return {
    day,
    month: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    tomorrow: new Date(day.getTime() + 86400000),
    reportStart: new Date(day.getTime() - 30 * 86400000),
    retention: new Date(day.getTime() - 90 * 86400000),
  };
}

export function createAiUsageJob(
  db: D1Store,
  actor: AiUsageActor,
  config: CaptureConfig,
  job: "assistant" | "capture_text" | "capture_photo",
) {
  return createD1AiUsageJob(db, actor, config, job);
}

export async function saveAiUsagePolicy(
  tx: Raw | D1Store,
  familyId: string,
  expectedRevision: number,
  policy: AiUsagePolicy,
  config: CaptureConfig | null,
) {
  if (isD1UsageDb(tx))
    return saveD1AiUsagePolicy(tx, familyId, expectedRevision, policy, config);
  const hash =
    config && policy.inputRateMicrousdPerMillion !== null
      ? aiConfigHash(config)
      : null;
  if (policy.inputRateMicrousdPerMillion !== null && !config)
    throw new AiUsageError("AI_PRICE_UNAVAILABLE");
  const count =
    await tx.$executeRaw`INSERT INTO "AiUsagePolicy" ("family_id","revision","enabled","daily_limit","user_daily_limit","monthly_budget_microusd","input_rate","output_rate","priced_config_hash")
    SELECT ${familyId},1,${policy.enabled},${policy.dailyLimit},${policy.userDailyLimit},${policy.monthlyBudgetMicrousd}::bigint,${policy.inputRateMicrousdPerMillion}::bigint,${policy.outputRateMicrousdPerMillion}::bigint,${hash} WHERE ${expectedRevision}=0
    ON CONFLICT ("family_id") DO NOTHING`;
  if (count === 1) return 1;
  const changed = await tx.$queryRaw<
    Array<{ revision: number }>
  >`UPDATE "AiUsagePolicy" SET "revision"="revision"+1,"enabled"=${policy.enabled},"daily_limit"=${policy.dailyLimit},"user_daily_limit"=${policy.userDailyLimit},"monthly_budget_microusd"=${policy.monthlyBudgetMicrousd}::bigint,"input_rate"=${policy.inputRateMicrousdPerMillion}::bigint,"output_rate"=${policy.outputRateMicrousdPerMillion}::bigint,"priced_config_hash"=${hash},"updated_at"=now()
    WHERE "family_id"=${familyId} AND "revision"=${expectedRevision} AND "revision"<2147483647 RETURNING "revision"`;
  return changed[0]?.revision ?? null;
}
