import { recipeSearchSchema } from "@/lib/recipe-search";
import { createRecipeSchema } from "@/lib/recipes";
test.each([
  { maxPrep: "unknown" },
  { minServings: "101" },
  { q: "x".repeat(121) },
])("invalid filters fail before querying: %j", (filters) => {
  expect(recipeSearchSchema.safeParse(filters).success).toBe(false);
});
test("unknown create protocols fail rather than creating a guessed recipe", () => {
  expect(
    createRecipeSchema.safeParse({
      title: "Fixture soup",
      creation_protocol: "future.v2",
    }).success,
  ).toBe(false);
});
