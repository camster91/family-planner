/**
 * Recipe editor persistence/readback on D1 (ported from the PostgreSQL
 * recipe-editor-roundtrip.integration.test.ts, retire-postgres step 3):
 * canonical POST/PATCH/GET through the real routes and D1 migrations.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { POST as collectionPOST } from "../route";
import { GET as detailGET, PATCH as detailPATCH } from "../[id]/route";

const familyId = "editor-family", userId = "editor-parent", otherFamily = "editor-other", otherUser = "editor-other-parent";

describe("guarded recipe editor persistence/readback on D1", () => {
  const d1 = useD1();
  const req = (body?: unknown, method?: string, as = userId) => routeRequest("/api/recipes", { as, body, method });
  const read = async (id: string, as = userId) => {
    const res = await json(await detailGET(req(undefined, "GET", as), params({ id })));
    expect(res.status).toBe(200);
    return res.body.recipe;
  };
  const patch = async (id: string, body: unknown) => (await detailPATCH(req(body, "PATCH"), params({ id }))).status;

  beforeEach(() => {
    d1.seed.household({ id: familyId, features: { meals: true }, members: [{ id: userId, role: "parent" }] });
    d1.seed.household({ id: otherFamily, features: { meals: true }, members: [{ id: otherUser, role: "parent" }] });
  });

  it("metadata-only PATCH retains legacy text and join rows, deliberate line replacement uses canonical normalization", async () => {
    const res = await json(await collectionPOST(req({ title: "Legacy", ingredients: [{ name: "Carrot", amount: 1.125 }, { name: "Onion", amount: 0.375 }] })));
    expect(res.status).toBe(201);
    const recipe = res.body.recipe;
    const raw = { description: "  Keep description  ", instructions: " Chop.\n\nSimmer.  " };
    d1.run('UPDATE "Recipe" SET description = ?, instructions = ? WHERE id = ?', raw.description, raw.instructions, recipe.id);
    d1.run('UPDATE "RecipeIngredient" SET unit = ?, note = ? WHERE id = ?', "  pcs  ", "  keep note  ", recipe.ingredients[1].id);
    const before = await read(recipe.id);
    expect(await patch(recipe.id, { title: "Legacy renamed" })).toBe(200);
    const metadata = await read(recipe.id);
    expect(metadata).toMatchObject(raw);
    expect(metadata.ingredients).toEqual(before.ingredients);

    const lines = metadata.ingredients.map((line: any, index: number) => ({
      ingredient_id: line.ingredient.id,
      amount: index === 0 ? 2.625 : Number(line.amount),
      unit: line.unit,
      note: line.note,
    }));
    expect(await patch(recipe.id, { ingredients: lines })).toBe(200);
    const changed = await read(recipe.id);
    expect(changed).toMatchObject(raw);
    expect(Number(changed.ingredients[0].amount)).toBe(2.625);
    expect(Number(changed.ingredients[1].amount)).toBe(0.375);
    expect(changed.ingredients[1]).toMatchObject({ unit: "pcs", note: "keep note" });

    // Renaming a line resolves another Ingredient; it does not rename the shared row.
    expect(await patch(recipe.id, {
      ingredients: [
        { name: "Aubergine", amount: 0.875, note: " diced " },
        { ingredient_id: metadata.ingredients[1].ingredient.id, amount: 0.375 },
      ],
    })).toBe(200);
    const renamed = await read(recipe.id);
    expect(renamed.ingredients.map((line: any) => line.ingredient.name)).toEqual(["Aubergine", "Onion"]);
    expect(Number(renamed.ingredients[0].amount)).toBe(0.875);
    expect(renamed.ingredients[0].note).toBe("diced");
    expect(d1.get<{ name: string }>('SELECT name FROM "Ingredient" WHERE id = ?', metadata.ingredients[0].ingredient.id)!.name).toBe("Carrot");

    expect(await patch(recipe.id, { ingredients: [] })).toBe(200);
    expect((await read(recipe.id)).ingredients).toEqual([]);
    expect(d1.count("RecipeIngredient", "recipe_id = ?", recipe.id)).toBe(0);
  });

  it("reads canonical name order rather than submitted array order after fresh joins", async () => {
    const created = await json(await collectionPOST(req({ title: "Roundtrip", ingredients: [{ name: "Zucchini", amount: 1.25, note: " sliced " }, { name: "Apple", amount: 0.375 }] })));
    expect(created.status).toBe(201);
    const id = created.body.recipe.id;
    let saved = await read(id);
    expect(saved.ingredients.map((line: any) => line.ingredient.name)).toEqual(["Apple", "Zucchini"]);
    expect(saved.ingredients.map((line: any) => Number(line.amount))).toEqual([0.375, 1.25]);
    const ids = saved.ingredients.map((line: any) => line.id);
    expect(await patch(id, {
      ingredients: [...saved.ingredients].reverse().map((line: any) => ({
        ingredient_id: line.ingredient.id,
        amount: Number(line.amount),
        unit: line.unit,
        note: line.note,
      })),
    })).toBe(200);
    saved = await read(id);
    expect(saved.ingredients.map((line: any) => line.ingredient.name)).toEqual(["Apple", "Zucchini"]);
    expect(saved.ingredients.map((line: any) => line.id)).not.toEqual(ids);
    expect(saved.ingredients[1].note).toBe("sliced");
  });

  it("another household can neither read nor edit the recipe", async () => {
    const id = (await json(await collectionPOST(req({ title: "Private", ingredients: [] })))).body.recipe.id;
    expect((await detailGET(req(undefined, "GET", otherUser), params({ id }))).status).toBe(404);
    expect((await detailPATCH(req({ title: "Mine" }, "PATCH", otherUser), params({ id }))).status).toBe(404);
    expect(d1.get<{ title: string }>('SELECT title FROM "Recipe" WHERE id = ?', id)!.title).toBe("Private");
  });
});
