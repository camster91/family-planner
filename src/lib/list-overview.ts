import { readD1ListOverview } from "./cloudflare/list-read";
import {
  type ListPaging,
} from "./list-paging";
import { type ListTypeKey } from "./list-type-filter";
type Actor = {
  userId: string;
  familyId: string;
  role: string;
  tokenVersion: number;
};
export type ListOverview = {
  familyName: string;
  canCreate: boolean;
  nextCursor: string | null;
  typeCounts: Record<ListTypeKey, number>;
  lists: Array<{
    id: string;
    name: string;
    image_url: string | null;
    type: string;
    description: string | null;
    updated_at: Date;
    creator: { name: string };
    _count: { items: number };
    checked_count: number;
    total_count: number;
  }>;
};
export async function readListOverview(
  actor: Actor,
  options: {
    type: ListTypeKey | null;
    paging: Extract<ListPaging, { paged: true }>;
  },
): Promise<ListOverview | null> {
  if (
    !["parent", "teen", "child"].includes(actor.role) ||
    !Number.isSafeInteger(actor.tokenVersion) ||
    actor.tokenVersion < 0
  )
    return null;
  return readD1ListOverview(
      { ...actor, generation: actor.tokenVersion },
      options,
    );
}
