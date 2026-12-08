import { readD1ListDetail } from "./cloudflare/list-read";
import {
  type ListItemPaging,
} from "./list-item-paging";
type Actor = {
  userId: string;
  familyId: string;
  role: string;
  tokenVersion: number;
};
export async function readListDetailPage(
  actor: Actor,
  listId: string,
  paging: Extract<ListItemPaging, { paged: true }>,
) {
  if (
    !["parent", "teen", "child"].includes(actor.role) ||
    !Number.isSafeInteger(actor.tokenVersion) ||
    actor.tokenVersion < 0
  )
    return { state: "forbidden" } as const;
  return readD1ListDetail(
      { ...actor, generation: actor.tokenVersion },
      listId,
      paging,
    );
}
