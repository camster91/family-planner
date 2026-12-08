/** Immutable copy provenance uses canonical Activity, not a task/plan store.
 * A deterministic primary key binds one fact to one freshly created Chore.
 * Existing Activity household/account erasure and portability remain in force.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { memberIdentityIdSchema as id } from "@/lib/member-subject-contract";
import { parseDateOnly } from "@/lib/dates";
export const PREPARATION_COPY_ACTION = "preparation_routine_copied";
export const preparationOriginFact = z
  .object({
    timeline: z.literal(1),
    actorKind: z.literal("person"),
    target: z.object({ kind: z.literal("chore"), id }).strict(),
    routineCopy: z
      .object({
        stackId: id,
        sourceChoreId: id,
        occurrenceDay: z
          .string()
          .refine((value) => parseDateOnly(value) !== null),
      })
      .strict(),
  })
  .strict();
export function preparationCopyFactId(familyId: string, choreId: string) {
  return `prep_copy_${createHash("sha256")
    .update(JSON.stringify(["preparation-routine-copy.v1", familyId, choreId]))
    .digest("hex")}`;
}
