import type { Prisma } from "@prisma/client";
import type { D1Store } from "../cloudflare/database";
import {
  D1FoodPlanningUnavailable,
  previewD1FoodPlan,
} from "../cloudflare/food-planning";
import { z } from "zod";
import { memberIdentityIdSchema as id } from "../member-subject-contract";
import { addDaysToKey, dayKeyFor } from "../local-day-key";
import {
  foodPreviewRequest
} from "./contract";
export { foodPreviewRequest } from "./contract";
export const foodPlanningEnabled = () =>
  process.env.FAMILY_FOOD_PLANNING_READY === "1";
export class FoodPlanningUnavailable extends Error {
  constructor(
    readonly code:
      | "UNAVAILABLE"
      | "FORBIDDEN"
      | "CONTEXT_CHANGED"
      | "INVALID_DATES"
      | "RECIPES_FILTER_REQUIRED"
      | "SOURCE_LIMIT" = "UNAVAILABLE",
  ) {
    super(code);
  }
}

const text = z.string().trim().min(1).max(500);
const amount = z.number().finite().min(0).max(100000);
const unit = z.string().max(100).nullable();
const ingredient = z.object({ id, name: text, unit });
const foodRecipeSelect = {
  id: true,
  title: true,
  servings: true,
  prep_time: true,
  cook_time: true,
  revision: true,
  created_at: true,
  updated_at: true,
  ingredients: {
    take: 101,
    orderBy: { id: "asc" },
    select: {
      id: true,
      amount: true,
      unit: true,
      ingredient: {
        select: { id: true, name: true, unit: true, family_id: true },
      },
    },
  },
} satisfies Prisma.RecipeSelect;
export type FoodPlanActor = {
  userId: string;
  familyId: string;
  role: string;
  generation: number;
};
export async function previewFoodPlan(
  db: D1Store,
  actor: FoodPlanActor,
  raw: z.infer<typeof foodPreviewRequest>,
  now = new Date(),
): Promise<Awaited<ReturnType<typeof previewD1FoodPlan>>> {
  const input = foodPreviewRequest.parse(raw);
  if (!foodPlanningEnabled()) throw new FoodPlanningUnavailable();
  if (!["parent", "teen"].includes(actor.role))
    throw new FoodPlanningUnavailable("FORBIDDEN");
  const today = dayKeyFor({ kind: "tz", timeZone: input.plan.timeZone })(now);
  if (
    !Number.isFinite(+now) ||
    input.plan.slots.some(
      (slot) => slot.date < today || slot.date > addDaysToKey(today, 31),
    )
  )
    throw new FoodPlanningUnavailable("INVALID_DATES");
  try {
    return await previewD1FoodPlan(db, actor, input, now);
  } catch (error) {
    if (error instanceof FoodPlanningUnavailable) throw error;
    if (error instanceof D1FoodPlanningUnavailable)
      throw new FoodPlanningUnavailable(error.code);
    if (error instanceof Error && error.name === "ZodError") throw error;
    throw new FoodPlanningUnavailable();
  }
}
