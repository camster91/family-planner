import { z } from "zod";
import { memberIdentityIdSchema } from "@/lib/member-subject-contract";
export const inboxQuery = z
  .object({
    source: z
      .enum(["checks", "preparation", "saved", "capture", "changes"])
      .default("checks"),
    after: memberIdentityIdSchema.optional(),
  })
  .strict();
export type InboxItem = {
  id: string;
  title: string;
  kind: "check" | "preparation";
};
export type InboxPage = {
  source: "checks" | "preparation" | "saved" | "capture" | "changes";
  items: InboxItem[];
  next: string | null;
  state: "available" | "paused" | "forbidden";
};
