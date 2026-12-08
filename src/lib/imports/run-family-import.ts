export const FAMILY_IMPORT_SOURCES = [
  "chore-champs",
  "meal-planner",
  "budget-app",
] as const;
export type FamilyImportSource = (typeof FAMILY_IMPORT_SOURCES)[number];

export function isFamilyImportSource(
  value: string,
): value is FamilyImportSource {
  return FAMILY_IMPORT_SOURCES.includes(value as FamilyImportSource);
}
