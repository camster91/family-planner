import { isAiUsageReady, isAiUsageAdopted } from "./ai-usage-gates";
import { type CaptureConfig } from "./capture";
import {
  type AiUsagePolicy
} from "./ai-usage-contract";
import type { D1Store } from "./cloudflare/database";
import {
  createD1AiUsageJob,
  saveD1AiUsagePolicy,
} from "./cloudflare/ai-usage";
export { AiUsageError } from "./ai-usage-errors";
export { aiConfigHash } from "./ai-usage-hash";
export type AiUsageActor = {
  userId: string;
  familyId: string;
  generation: number;
  role?: string;
};
export type AiUsageJob = ReturnType<typeof createAiUsageJob>;
export { isAiUsageReady, isAiUsageAdopted } from "./ai-usage-gates";
export function createAiUsageJob(
  db: D1Store,
  actor: AiUsageActor,
  config: CaptureConfig,
  job: "assistant" | "capture_text" | "capture_photo",
) {
  return createD1AiUsageJob(db, actor, config, job);
}

export async function saveAiUsagePolicy(
  db: D1Store,
  familyId: string,
  expectedRevision: number,
  policy: AiUsagePolicy,
  config: CaptureConfig | null,
) {
  return saveD1AiUsagePolicy(db, familyId, expectedRevision, policy, config);
}
