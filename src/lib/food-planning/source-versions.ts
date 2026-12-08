import { z } from "zod";
import { memberIdentityIdSchema as id } from "../member-subject-contract";
export const FOOD_SOURCE_KINDS = [
  "Family",
  "User",
  "Recipe",
  "RecipeIngredient",
  "Ingredient",
  "InventoryItem",
  "FamilyMeal",
  "MealPrepSession",
  "MealBatch",
  "MealBatchConsumption",
  "List",
] as const;
export type FoodSourceKind = (typeof FOOD_SOURCE_KINDS)[number];
export type FoodSourceSelection = Partial<
  Record<FoodSourceKind, readonly string[]>
>;
const version = z
  .object({
    kind: z.enum(FOOD_SOURCE_KINDS),
    id,
    generation: z.string().uuid(),
    epoch: z.number().int().min(0).max(2147483646),
  })
  .strict();
export type FoodSourceVersion = z.infer<typeof version>;
export class FoodSourceVersionsUnavailable extends Error {
  readonly code = "FOOD_SOURCE_VERSIONS_UNAVAILABLE";
  constructor() {
    super("Food source continuity could not be checked.");
  }
}
