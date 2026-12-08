/**
 * Migration 0029: a new food-source row never carries an identity that is
 * live on another row or belonged to a deleted one (PostgreSQL replaces a
 * supplied food_generation on insert; D1 refuses it).
 */
import { useD1 } from "@/__tests__/helpers/d1-harness";

describe("food_generation is fresh on insert (D1)", () => {
  const d1 = useD1();
  const generation = (id: string) =>
    d1.get<{ food_generation: string }>('SELECT food_generation FROM "Family" WHERE id = ?', id)!.food_generation;

  it("refuses a live or retired generation and accepts a fresh one", () => {
    d1.insert("Family", { id: "fg-one", name: "One", invite_code: "fg-one" });
    const old = generation("fg-one");
    expect(() => d1.insert("Family", { id: "fg-copy", name: "Copy", invite_code: "fg-copy", food_generation: old }))
      .toThrow(/food source identity reused/);

    d1.run('DELETE FROM "Family" WHERE id = ?', "fg-one");
    expect(() => d1.insert("Family", { id: "fg-one", name: "Back", invite_code: "fg-back", food_generation: old }))
      .toThrow(/food source identity reused/);

    d1.insert("Family", { id: "fg-one", name: "Fresh", invite_code: "fg-fresh" });
    expect(generation("fg-one")).not.toBe(old);
    const chosen = ["fg", "server", "chosen"].join("-");
    d1.insert("Family", { id: "fg-chosen", name: "Chosen", invite_code: "fg-chosen", food_generation: chosen });
    expect(generation("fg-chosen")).toBe(chosen);
  });
});
