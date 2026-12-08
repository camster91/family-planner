/** Server-only expand/rollback compatibility. No generated overlay is required. */
import { createHash } from "node:crypto";
import {
  RESPONSIBILITY_PROTOCOL,
  ResponsibilityError,
  type ResponsibilityTarget,
} from "@/lib/responsibility";
export type ResponsibilitySourceEpoch = {
  generation: string;
  epoch: number;
  recurrence_id?: string | null;
  root_generation?: string | null;
  root_epoch?: number | null;
};
const validGeneration = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const validEpoch = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= 0 &&
  (value as number) < 2147483647;
/** Epoch + immutable per-insertion nonce closes changed-away/back and recreated
 * target ABA. A chore also binds its current root epoch. No content enters hash. */
export function responsibilitySourceToken(
  target: ResponsibilityTarget,
  familyId: string,
  source: ResponsibilitySourceEpoch,
): string {
  if (!validGeneration(source.generation) || !validEpoch(source.epoch))
    throw new ResponsibilityError("UNAVAILABLE");
  const hasRoot = target.kind === "chore" && source.recurrence_id != null;
  if (
    hasRoot &&
    (!validGeneration(source.root_generation) || !validEpoch(source.root_epoch))
  )
    throw new ResponsibilityError("UNAVAILABLE");
  return createHash("sha256")
    .update(
      JSON.stringify([
        RESPONSIBILITY_PROTOCOL,
        target.kind,
        target.id,
        familyId,
        source.generation,
        source.epoch,
        ...(hasRoot
          ? [source.recurrence_id, source.root_generation, source.root_epoch]
          : []),
      ]),
    )
    .digest("hex");
}
