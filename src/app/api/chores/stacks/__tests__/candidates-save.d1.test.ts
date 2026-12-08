/**
 * Routine stack editor round trip on D1: the fingerprint the candidates route
 * hands the editor must match what the save route recomputes, so a routine
 * built from existing chores saves. (Regression: the D1 candidate read left
 * family_id out of the row it fingerprinted, so every such save on D1 was
 * refused with ROUTINE_STACK_CONFLICT "A selected step changed".)
 *
 * It then reopens the routine through the read route (the editor's schema is
 * strict) and saves it again with a rename, a reorder and a step moved to an
 * account, which the editor sends without a member id: the save takes the
 * account's household member instead of clearing it (Chore triggers refuse
 * clearing a canonical subject).
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { defaultFeatures } from "@/lib/features";
import { GET as CANDIDATES } from "../candidates/route";
import { GET as READ, POST as SAVE } from "../route";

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
    // Linked household members, as every migrated household has.
    for (const [member, user, role] of [["stack-rt-m-parent", PARENT, "parent"], ["stack-rt-m-child", CHILD, "child"]]) {
      d1.insert("HouseholdMember", { id: member, family_id: FAMILY, name: role, role });
      d1.insert("HouseholdMemberLegacyMapping", { user_id: user, member_id: member, family_id: FAMILY });
    }
    for (const [id, title] of [["stack-rt-teeth", "Brush teeth"], ["stack-rt-dress", "Get dressed"]])
      d1.insert("Chore", { id, family_id: FAMILY, title, created_by: PARENT, assigned_to: CHILD, assigned_member_id: "stack-rt-m-child", due_date: new Date(`${DAY}T00:00:00Z`), frequency: "once" });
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

    // The editor reopens the saved routine through the read route; its schema
    // is strict, so the response carries exactly these keys.
    const reread = await json(await READ(routeRequest(`/api/chores/stacks?stack_id=${saved.body.stack_id}&occurrence_date=${DAY}`, { as: PARENT })));
    expect(reread.status).toBe(200);
    expect(Object.keys(reread.body).sort()).toEqual(["compact", "fingerprint", "members", "occurrence_date", "stack", "steps"]);
    expect(Object.keys(reread.body.stack).sort()).toEqual(["family_id", "id", "label", "version"]);
    expect(reread.body.occurrence_date).toBe(DAY);
    for (const step of reread.body.steps as Array<Record<string, unknown>>) {
      expect(Object.keys(step).sort()).toEqual([
        "assigned_member_id", "assigned_to", "completed_at", "description", "difficulty", "due_date", "frequency", "icon",
        "id", "is_template", "member_subject_erased", "photo_url", "photo_verified", "points", "recurrence_id", "routine",
        "routine_order", "status", "title", "verified_at", "verified_notes", "weekly_days",
      ]);
      expect(String(step.due_date).slice(0, 10)).toBe(DAY);
    }
    for (const member of reread.body.members as Array<Record<string, unknown>>)
      expect(Object.keys(member).sort()).toEqual(["displayName", "id", "role", "subjectState"]);

    // Reorder the reopened routine as the editor does: the stack fingerprint
    // from the read, each step by id with no step fingerprint.
    const reread_steps = (reread.body.steps as Array<Record<string, any>>).slice().reverse();
    const reorder = await json(await SAVE(routeRequest("/api/chores/stacks", {
      as: PARENT,
      headers: { "Idempotency-Key": "stack-rt-save-key-0003" },
      body: {
        scope: "occurrence",
        family_id: FAMILY,
        stack_id: saved.body.stack_id,
        occurrence_date: DAY,
        label: "Morning edited",
        steps: reread_steps.map((s, i) => ({
          chore_id: s.id, description: s.description, assigned_to: i === 0 ? PARENT : s.assigned_to, assigned_member_id: i === 0 ? null : s.assigned_member_id,
          due_date: String(s.due_date).slice(0, 10), frequency: s.frequency, weekly_days: s.weekly_days, difficulty: s.difficulty,
          icon: s.icon, recurrence_id: s.recurrence_id, is_template: s.is_template,
        })),
        remove_chore_ids: [],
        expected_fingerprint: reread.body.fingerprint,
      },
    })));
    if (reorder.status !== 200) throw new Error(JSON.stringify(reorder.body));

    // A chore changed after the editor loaded it is still refused.
    d1.run('UPDATE "Chore" SET routine = ? WHERE id = ?', "Other", "stack-rt-teeth");
    d1.run('UPDATE "Chore" SET routine_stack_id = NULL WHERE family_id = ?', FAMILY);
    d1.run('DELETE FROM "RoutineStack" WHERE family_id = ?', FAMILY);
    const stale = await json(await save("stack-rt-save-key-0002"));
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("ROUTINE_STACK_CONFLICT");
  });
});
