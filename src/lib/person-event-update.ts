import { updateD1PersonEvent } from "./cloudflare/event-update";
import type { z } from "zod";
import type { updateEventSchema } from "./validations";
import { type PersonEventActor } from "./person-event-authority";
import type { EffectResult } from "./idempotency";

export async function updatePersonEvent(
  actor: PersonEventActor,
  input: z.infer<typeof updateEventSchema>,
): Promise<EffectResult> {
  return updateD1PersonEvent(actor, input);
}
