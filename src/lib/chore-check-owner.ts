import type { ChoreCheckOwner } from "@/lib/chore-check-command-shared";

export async function renewChoreCheckOwner(owner: ChoreCheckOwner) {
  const { renewD1ChoreReadOwner } = await import("@/lib/cloudflare/chore-read-owner");
  return owner.role === "parent" && renewD1ChoreReadOwner(owner);
}
