/**
 * Recipe create replay containment on D1 (ported from the PostgreSQL
 * recipe-write.integration.test.ts, retire-postgres step 3).
 *
 * The Postgres suite drove `createRecipeWithReceipt(prisma, ...)`. On D1,
 * POST /api/recipes runs `createD1Recipe` (recipe, new ingredients and the
 * compact receipt in one batch) and then rereads the recipe; the receipt
 * reader is `readD1RecipeReceipt`. Driven here through the real route and the
 * D1 twins.
 *
 * Not ported: the "terminal source refusal" case. D1 receipts store only
 * successful outcomes (executeD1PersonEffect), so a 409 RECIPE_SOURCE_EXISTS
 * is not retained for the key; a delayed retry after the source recipe is
 * deleted is evaluated afresh. Recorded as a D1 difference.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { RECIPE_OWNER_PROTOCOL } from "@/lib/recipe-owner-contract";
import { POST } from "@/app/api/recipes/route";
import { createD1Recipe, readD1RecipeReceipt } from "@/lib/cloudflare/recipe-library";

const family = "fx-recipe-receipt-family", other = "fx-recipe-receipt-other";
const user = "fx-recipe-receipt-parent", otherUser = "fx-recipe-receipt-other-parent";
const actor = { familyId: family, userId: user, role: "parent", generation: 0 };
const KEY = "55555555-5555-4555-8555-555555555555";
const input = {
  creation_protocol: "herewoven.recipe-create.v1" as const,
  title: "Fixture soup",
  instructions: "Fixture method. ".repeat(800),
  ingredients: [{ name: "Fixture onion", amount: 2 }],
};

describe("recipe create replay containment on D1", () => {
  const d1 = useD1();
  const post = (body: unknown, key: string | null = KEY, tokenVersion = 0, as = user) =>
    POST(routeRequest("/api/recipes", { as, tokenVersion, body, headers: key ? { "Idempotency-Key": key } : undefined }));
  const recipes = () => d1.count("Recipe", "family_id = ?", family);

  beforeEach(() => {
    d1.seed.household({ id: family, features: { meals: true }, members: [{ id: user, role: "parent" }] });
    d1.seed.household({ id: other, features: { meals: true }, members: [{ id: otherUser, role: "parent" }] });
  });

  it("hydrates only the stored insertion generation for an ordinary create", async () => {
    const result = await createD1Recipe(actor, input, KEY, d1.db);
    expect(result.status).toBe(201);
    const identity = result.body as { recipeId: string; recipeGeneration: string };
    expect(identity.recipeGeneration).toMatch(/^[a-f0-9-]{36}$/i);
    const hash = hashIdempotentRequest("recipe.create", input);
    expect((await readD1RecipeReceipt(actor, KEY, hash, d1.db)).body).toEqual({ state: "committed", current: "present" });
    // food_generation is trigger-protected on D1; removal is the observable change.
    d1.run('DELETE FROM "Recipe" WHERE id = ?', identity.recipeId);
    expect((await readD1RecipeReceipt(actor, KEY, hash, d1.db)).body).toEqual({ state: "committed", current: "removed" });
  });

  it("does not let a new generation adopt an older owner-bound create body", async () => {
    const bound = {
      ...input,
      creation_issued_at: Date.now(),
      creation_owner: { protocol: RECIPE_OWNER_PROTOCOL, actorId: user, familyId: family, role: "parent", generation: 0 },
    };
    expect(hashIdempotentRequest("recipe.create", bound)).not.toBe(
      hashIdempotentRequest("recipe.create", { ...bound, creation_owner: { ...bound.creation_owner, generation: 1 } }),
    );
    expect((await post(bound)).status).toBe(201);
    d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', user);
    expect((await post(bound)).status).toBe(401);
    const adopted = await post(bound, "66666666-6666-4666-8666-666666666666", 1);
    expect(adopted.status).toBe(409);
    expect((await json(adopted)).body.error.code).toBe("RECIPE_OWNER_CHANGED");
    expect(recipes()).toBe(1);
  });

  it("concurrent exact retries create one recipe and one ingredient set, even with a long method", async () => {
    const results = await Promise.all([post(input), post(input)]);
    expect(results.map((r) => r.status).every((s) => s === 201 || s === 409)).toBe(true);
    expect(recipes()).toBe(1);
    const saved = d1.get<{ response_status: number; response_body: string }>(
      'SELECT response_status, response_body FROM "IdempotencyRecord" WHERE key = ?', KEY)!;
    expect(saved.response_status).toBe(201);
    expect(saved.response_body.length).toBeLessThan(512);
    const replay = await post(input);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    const detail = (await json(replay)).body.recipe;
    expect(detail.instructions).toBe(input.instructions.trim());
    expect(detail.ingredients).toHaveLength(1);
  });

  it("a lost-response retry does not resurrect a recipe deleted after the original save", async () => {
    const first = await post(input);
    expect(first.status).toBe(201);
    const id = (await json(first)).body.recipe.id as string;
    d1.run('DELETE FROM "Recipe" WHERE id = ?', id);
    const routed = await post(input);
    expect(routed.status).toBe(409);
    expect((await json(routed)).body.error.code).toBe("RECIPE_NO_LONGER_AVAILABLE");
    expect(recipes()).toBe(0);
  });

  it("revoked session generations cannot hydrate or replay private recipe content", async () => {
    expect((await post(input)).status).toBe(201);
    d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', user);
    expect((await post(input)).status).toBe(401);
    expect((await readD1RecipeReceipt(actor, KEY, hashIdempotentRequest("recipe.create", input), d1.db)).status).toBe(401);
  });

  it("a failed receipt write rolls back the recipe and resolved ingredient rows", async () => {
    d1.sql.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON "IdempotencyRecord" BEGIN SELECT RAISE(ABORT, 'Fixture receipt failure'); END`);
    expect((await post(input)).status).toBe(500);
    expect(recipes()).toBe(0);
    expect(d1.count("Ingredient", "family_id = ?", family)).toBe(0);
    expect(d1.count("IdempotencyRecord")).toBe(0);
  });

  it("another household never sees the receipt or the recipe", async () => {
    expect((await post(input)).status).toBe(201);
    const foreign = { familyId: other, userId: otherUser, role: "parent", generation: 0 };
    expect((await readD1RecipeReceipt(foreign, KEY, hashIdempotentRequest("recipe.create", input), d1.db)).body).toEqual({ state: "absent" });
    expect(d1.count("Recipe", "family_id = ?", other)).toBe(0);
  });
});
