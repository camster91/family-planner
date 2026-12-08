import { z } from "zod";
const number = (max: number) =>
  z.coerce.number().int().min(1).max(max).optional();
export const recipeSearchSchema = z.object({
  q: z.string().trim().max(120).optional(),
  ingredient: z.string().trim().max(100).optional(),
  maxPrep: number(1440),
  minServings: number(100),
  favorite: z.enum(["1"]).optional(),
  collection: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional(),
});
export type RecipeSearch = z.infer<typeof recipeSearchSchema>;
