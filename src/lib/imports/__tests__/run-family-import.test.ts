import { isFamilyImportSource } from "../run-family-import";

describe("family import dispatcher", () => {
  it("allowlists only supported source apps", () => {
    expect(isFamilyImportSource("chore-champs")).toBe(true);
    expect(isFamilyImportSource("meal-planner")).toBe(true);
    expect(isFamilyImportSource("budget-app")).toBe(true);
    expect(isFamilyImportSource("../budget-app")).toBe(false);
  });
});
