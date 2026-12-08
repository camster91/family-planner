import { z } from "zod";
const name = z.string().trim().min(1).max(100);
const profileRole = z.enum(["child", "teen", "parent"]);
const age = z.number().int().min(0).max(120).nullable().optional();
export type HouseholdProfileRole = z.infer<typeof profileRole>;
const target = {
  id: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
};
export const householdProfileCommand = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create"),
      name,
      role: profileRole.default("child"),
      age,
    })
    .strict(),
  z
    .object({
      action: z.literal("edit"),
      ...target,
      name,
      role: profileRole.optional(),
      age,
    })
    .strict(),
  z.object({ action: z.literal("archive"), ...target }).strict(),
]);
export const publicProfile = z
  .object({
    id: z.string(),
    family_id: z.string(),
    name: z.string(),
    role: profileRole,
    age: z.number().int().nullable(),
    archived_at: z.string().nullable(),
    revision: z.number().int(),
  })
  .strict();
export type PublicHouseholdProfile = z.infer<typeof publicProfile>;
/** Compatibility alias for callers that only use the original child slice. */
export type PublicChildProfile = Omit<PublicHouseholdProfile, "role"> & {
  role: "child";
};

export class HouseholdProfileError extends Error {
  constructor(
    public readonly code:
      | "INVALID"
      | "UNAUTHORIZED"
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "CONFLICT"
      | "KEY_REUSED",
  ) {
    super("The household profile change could not be applied.");
    this.name = "HouseholdProfileError";
  }
}
