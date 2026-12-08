/**
 * Routine stack editor round trip on D1: the fingerprint the candidates route
 * hands the editor must match what the save route recomputes, so a routine
 * built from existing chores saves. (Regression: the D1 candidate read left
 * family_id out of the row it fingerprinted, so every such save on D1 was
 * refused with ROUTINE_STACK_CONFLICT "A selected step changed".)
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { defaultFeatures } from "@/lib/features";
import { GET as CANDIDATES } from "../candidates/route";
import { POST as SAVE } from "../route";

const FAMILY = "stack-rt-family";
const PARENT = "stack-rt-parent";
const CHILD = "stack-rt-child";
const DAY = "2026-10-11";

describe("routine stack candidates → save on D1", () => {
  const d1 = useD1();

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY,
      features: { ...defaultFeatures(), chores: true },
      members: [
        { id: PARENT, role: "parent", name: "Parent" },
        { id: CHILD, role: "child", name: "Child" },
      ],
    });
    for (const [id, title] of [["stack-rt-teeth", "Brush teeth"], ["stack-rt-dress", "Get dressed"]])
      d1.insert("Chore", { id, family_id: FAMILY, title, created_by: PARENT, assigned_to: CHILD, due_date: new Date(`${DAY}T00:00:00Z`), frequency: "once" });
  });

  it("saves a routine from existing chores with the fingerprints the editor was given", async () => {
    const listed = await json(await CANDIDATES(routeRequest(`/api/chores/stacks/candidates?occurrence_date=${DAY}`, { as: PARENT })));
    expect(listed.status).toBe(200);
    const candidates = listed.body.candidates as Array<Record<string, unknown>>;
    expect(candidates.map((c) => c.id).sort()).toEqual(["stack-rt-dress", "stack-rt-teeth"]);
    expect(candidates[0]).not.toHaveProperty("family_id");

    const body = {
      family_id: FAMILY,
      occurrence_date: DAY,
      label: "Morning",
      expected_fingerprint: "",
      steps: candidates.map((c, index) => ({
        chore_id: c.id,
        expected_fingerprint: c.expected_fingerprint,
        assigned_to: c.assigned_to,
        due_date: c.due_date,
        frequency: c.frequency,
        routine_order: index + 1,
      })),
    };
    const save = (key: string) => SAVE(routeRequest("/api/chores/stacks", { as: PARENT, body, headers: { "Idempotency-Key": key } }));
    const saved = await json(await save("stack-rt-save-key-0001"));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body));
    expect(saved.body.stack_id).toEqual(expect.any(String));
    expect(d1.count("Chore", "family_id = ? AND routine_stack_id = ?", FAMILY, saved.body.stack_id)).toBe(2);

    // A chore changed after the editor loaded it is still refused.
    d1.run('UPDATE "Chore" SET routine = ? WHERE id = ?', "Other", "stack-rt-teeth");
    d1.run('UPDATE "Chore" SET routine_stack_id = NULL WHERE family_id = ?', FAMILY);
    d1.run('DELETE FROM "RoutineStack" WHERE family_id = ?', FAMILY);
    const stale = await json(await save("stack-rt-save-key-0002"));
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("ROUTINE_STACK_CONFLICT");
  });
});
