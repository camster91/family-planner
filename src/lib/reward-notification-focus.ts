export type RewardNotificationFocus = {
  id: string; sourceGeneration: string; name: string; description: string | null; cost: number; icon: string | null;
  status: "available" | "claimed" | "approved" | "redeemed"; active: boolean;
  claimedById: string | null; claimedByName: null;
};
