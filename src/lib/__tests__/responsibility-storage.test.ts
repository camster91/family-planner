/** Authored source cases, not migration/lock/database proof. */
import type { Prisma } from "@prisma/client";
import {
  responsibilitySourceToken
} from "@/lib/responsibility-storage";
const target = { kind: "chore" as const, id: "chore-a" };
const source = { generation: "00000000-0000-4000-8000-000000000001", epoch: 0 };
it("binds generation, epoch, household, target kind and recurring root without private content", () => {
  const first = responsibilitySourceToken(target, "family-a", source);
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  for (const value of [
    responsibilitySourceToken(target, "family-a", { ...source, epoch: 2 }),
    responsibilitySourceToken(target, "family-a", {
      ...source,
      generation: "00000000-0000-4000-8000-000000000002",
    }),
    responsibilitySourceToken(target, "family-b", source),
    responsibilitySourceToken(
      { kind: "pickup", id: target.id },
      "family-a",
      source,
    ),
  ])
    expect(value).not.toBe(first);
  const recurring = {
    ...source,
    recurrence_id: "root-a",
    root_generation: source.generation,
    root_epoch: 1,
  };
  expect(responsibilitySourceToken(target, "family-a", recurring)).not.toBe(
    responsibilitySourceToken(target, "family-a", {
      ...recurring,
      root_epoch: 2,
    }),
  );
});
it("holds unknown, missing-root and saturated epochs instead of accepting ambiguous source continuity", () => {
  for (const patch of [
    { generation: "unknown" },
    { epoch: -1 },
    { epoch: 2147483647 },
    { recurrence_id: "root-a" },
  ])
    expect(() =>
      responsibilitySourceToken(target, "family-a", { ...source, ...patch }),
    ).toThrow("UNAVAILABLE");
});
function fixture(ready: boolean, rows: unknown[] = []) {
  const query = jest.fn(async (strings: TemplateStringsArray) =>
    strings.join("?").includes("pg_attribute") ? [{ ready }] : rows,
  );
  return {
    tx: { $queryRaw: query } as unknown as Prisma.TransactionClient,
    query,
  };
}
