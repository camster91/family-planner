import { deleteD1ListItem } from "./cloudflare/list-write";
import {
  type PersonListItemActor,
} from "./person-list-item-authority";
import type { EffectResult } from "./idempotency";

/** Live-only destructive action; no offline queue, keyed replay or new delete policy. */
export function deletePersonListItem(
  itemId: string,
  actor: PersonListItemActor,
): Promise<EffectResult> {
  return deleteD1ListItem(
      {
        userId: actor.addedBy,
        familyId: actor.familyId,
        role: actor.role,
        generation: actor.generation,
      },
      itemId,
    );
}
