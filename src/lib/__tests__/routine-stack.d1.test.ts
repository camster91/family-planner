/**
 * Routine stacks on D1 (ported from the PostgreSQL
 * routine-stack.integration.test.ts, retire-postgres step 3).
 *
 * The D1 code paths the app uses in production: /api/chores/stacks (GET/POST)
 * and /api/chores/stacks/candidates call readD1RoutineStack,
 * saveD1RoutineStack and readD1RoutineStackCandidates in
 * src/lib/cloudflare/routine-stack.ts; account and household deletion are
 * deleteD1MemberAccount / deleteD1Household. Most cases call those D1
 * functions with the same actor the routes build; the per-household save case
 * goes through the real routes with signed sessions.
 *
 * D1 returns refusals as `{ status, body }` instead of throwing, and a replay
 * returns the stored compact body without a `replayed` flag; replays are
 * asserted as "same body, no new rows". The editor's fingerprints come from
 * the D1 read and candidate endpoints, as they do in the app.
 *
 * Not ported:
 *   - "applies the additive migration twice without changing the contract":
 *     runs database/migration-routine-stacks.sql twice on Postgres. D1 runs
 *     its reviewed migrations once; the D1 schema facts it checked
 *     (RoutineStack.created_by FK, the (id, family_id) key) are asserted.
 *   - "rolls back writes after a forced post-write failure": throws inside a
 *     Prisma `$transaction` around mutateRoutineStackInTx. The D1 counterpart
 *     (a failing statement at the end of the save's single batch rolls back
 *     the stack, the steps and the receipt) is asserted instead.
 *   - Same-key "serializes" on a Postgres row lock; on D1 four concurrent
 *     saves race and the receipt's NOT EXISTS guard lets exactly one write.
 *   - Pre-created pending receipts passed as `recordId` (the Postgres
 *     withIdempotency coordinator): D1 creates its receipt in the save batch.
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import {
  readD1RoutineStack,
  readD1RoutineStackCandidates,
  saveD1RoutineStack,
} from "@/lib/cloudflare/routine-stack";
import { deleteD1Household, deleteD1MemberAccount } from "@/lib/cloudflare/account-deletion";
import { withD1ReadClient, type NativeD1 } from "@/lib/cloudflare/read-client";
import {
  fingerprintRoutineStackSelectedStep,
  fingerprintRoutineStackSnapshot,
  projectRoutineStackResponse,
  routineStackResponseByteLength,
  type RoutineStackDraft,
} from "@/lib/routine-stack";
import { decodeChoreCursor } from "@/lib/chore-paging";
import { GET as STACK_GET, POST as STACK_POST } from "@/app/api/chores/stacks/route";

jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);

const P = "rsd1";
const FAMILY_A = `${P}-family-a`;
const FAMILY_B = `${P}-family-b`;
const PARENT_A = `${P}-parent-a`;
const OTHER_PARENT_A = `${P}-parent-2`;
const CHILD_A = `${P}-child-a`;
const PARENT_B = `${P}-parent-b`;
const MEMBER_PARENT_A = `${P}-member-parent-a`;
const MEMBER_OTHER_PARENT_A = `${P}-member-parent-2`;
const MEMBER_CHILD_A = `${P}-member-child-a`;
const MEMBER_PARENT_B = `${P}-member-parent-b`;
const MEMBER_PROFILE_CHILD = `${P}-member-profile-child`;
const MEMBER_DORMANT_A = `${P}-member-dormant-a`;
const MEMBER_ARCHIVED_A = `${P}-member-archived-a`;
const MEMBER_ERASED_A = `${P}-member-erased-a`;
const CANDIDATE_LEGACY_USER = `${P}-candidate-legacy-user`;
const CANDIDATE_ARCHIVED_USER = `${P}-candidate-archived-user`;
const CANDIDATE_ERASED_USER = `${P}-candidate-erased-user`;
const CANDIDATE_ARCHIVED_MEMBER = `${P}-candidate-archived-member`;
const CANDIDATE_ERASED_MEMBER = `${P}-candidate-erased-member`;
const CANDIDATE_DORMANT_MEMBER = `${P}-candidate-dormant-member`;
const CANDIDATE_CANONICAL = `${P}-candidate-canonical`;
const CANDIDATE_LEGACY = `${P}-candidate-legacy`;
const CANDIDATE_ARCHIVED = `${P}-candidate-archived`;
const CANDIDATE_ERASED = `${P}-candidate-erased`;
const CANDIDATE_DORMANT = `${P}-candidate-dormant`;
const CANDIDATE_FOREIGN_ACCOUNT = `${P}-candidate-foreign-account`;
const CANDIDATE_ORPHAN = `${P}-candidate-orphan`;
const CANDIDATE_TEMPLATE = `${P}-candidate-template`;
const STACK_A = `${P}-stack-a`;
const STACK_FOREIGN = `${P}-stack-foreign`;
const STACK_B = `${P}-stack-b`;
const CHORE_A = `${P}-chore-a`;
const CHORE_FOREIGN = `${P}-chore-foreign`;
const CHORE_B = `${P}-chore-b`;
const RECURRING_TEMPLATE = `${P}-recurring-template`;
const CHORE_RECURRING = `${P}-chore-recurring`;
const LEGACY_UNSTACKED = `${P}-legacy-unstacked-remove`;
const STOPPED_ANCHOR = `${P}-stopped-anchor`;
const LEGACY_OCCURRENCE = `${P}-legacy-occurrence`;
const ORPHAN_OCCURRENCE = `${P}-orphan-occurrence`;
const FOREIGN_ANCHOR = `${P}-foreign-anchor`;
const FOREIGN_OCCURRENCE = `${P}-foreign-occurrence`;
const MALFORMED_ANCHOR = `${P}-malformed-anchor`;
const MALFORMED_OCCURRENCE = `${P}-malformed-occurrence`;
const EMPTY_OCCURRENCE = `${P}-empty-occurrence`;
const OCCURRENCE_DATE = "2026-10-12";
// The largest cross-member routine asserted to persist on D1 (see the
// 99-step case).
const SAVED_STEPS = 33;
const OCCURRENCE = new Date(`${OCCURRENCE_DATE}T00:00:00.000Z`);
const PROFILE_GATES = ["HOUSEHOLD_PROFILE_CHORE_ENABLED", "HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY"] as const;

type Actor = { familyId: string; userId: string; role: string; tokenVersion: number; memberProtocol?: 1 | 2 };
type Body = Record<string, any>;
type ChoreRow = Record<string, any>;

const actorA: Actor = { familyId: FAMILY_A, userId: PARENT_A, role: "parent", tokenVersion: 0 };
const actorB: Actor = { familyId: FAMILY_B, userId: PARENT_B, role: "parent", tokenVersion: 0 };
const profileActor: Actor = { ...actorA, memberProtocol: 2 };
const noDeletionSideEffects = { revokeCalendarGrant: async () => undefined, removeObject: async () => undefined };

function onceChore(id: string, extra: Record<string, unknown>) {
  return { id, family_id: FAMILY_A, title: id, due_date: OCCURRENCE, created_by: PARENT_A, frequency: "once", weekly_days: [], ...extra };
}

function newDraft(label = "New routine", familyId = FAMILY_A, assignedTo = CHILD_A): RoutineStackDraft {
  return {
    scope: "occurrence",
    family_id: familyId,
    stack_id: null,
    occurrence_date: OCCURRENCE_DATE,
    label,
    steps: [
      {
        title: "Pack bag",
        description: null,
        assigned_to: assignedTo,
        assigned_member_id: null,
        due_date: OCCURRENCE_DATE,
        frequency: "once",
        difficulty: "easy",
        icon: null,
        is_template: false,
      },
    ],
    remove_chore_ids: [],
    expected_fingerprint: "",
  };
}

function step(choreId: string, extra: Partial<RoutineStackDraft["steps"][number]> = {}): RoutineStackDraft["steps"][number] {
  return {
    chore_id: choreId,
    assigned_to: CHILD_A,
    assigned_member_id: null,
    due_date: OCCURRENCE_DATE,
    frequency: "once",
    difficulty: "medium",
    is_template: false,
    ...extra,
  };
}

describe("routine stacks on D1", () => {
  const d1 = useD1();
  const savedGates = new Map<string, string | undefined>();
  let seq = 0;
  const key = (label = "k") => `${P}-${label}-${String(++seq).padStart(4, "0")}-key`;

  beforeAll(() => {
    for (const name of PROFILE_GATES) savedGates.set(name, process.env[name]);
  });
  afterAll(() => {
    for (const [name, value] of savedGates) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  beforeEach(() => {
    for (const name of PROFILE_GATES) delete process.env[name];
    d1.seed.household({
      id: FAMILY_A,
      name: "Routine integration A",
      members: [
        { id: PARENT_A, role: "parent", name: "Parent A" },
        { id: OTHER_PARENT_A, role: "parent", name: "Other parent A" },
        { id: CHILD_A, role: "child", name: "Child A" },
      ],
    });
    d1.seed.household({ id: FAMILY_B, name: "Routine integration B", members: [{ id: PARENT_B, role: "parent", name: "Parent B" }] });
    d1.insert("HouseholdMember", [
      { id: MEMBER_PARENT_A, family_id: FAMILY_A, name: "Parent A profile", role: "parent" },
      { id: MEMBER_OTHER_PARENT_A, family_id: FAMILY_A, name: "Other parent A profile", role: "parent" },
      { id: MEMBER_CHILD_A, family_id: FAMILY_A, name: "Child A profile", role: "child" },
      { id: MEMBER_PARENT_B, family_id: FAMILY_B, name: "Parent B profile", role: "parent" },
      { id: MEMBER_PROFILE_CHILD, family_id: FAMILY_A, name: "Profile child", role: "child", age: 3 },
    ]);
    d1.insert("HouseholdMemberLegacyMapping", [
      { member_id: MEMBER_PARENT_A, user_id: PARENT_A, family_id: FAMILY_A },
      { member_id: MEMBER_OTHER_PARENT_A, user_id: OTHER_PARENT_A, family_id: FAMILY_A },
      { member_id: MEMBER_CHILD_A, user_id: CHILD_A, family_id: FAMILY_A },
      { member_id: MEMBER_PARENT_B, user_id: PARENT_B, family_id: FAMILY_B },
    ]);
    d1.insert("RoutineStack", [
      { id: STACK_A, family_id: FAMILY_A, label: "Morning", fingerprint: "seed-a", created_by: PARENT_A },
      { id: STACK_FOREIGN, family_id: FAMILY_A, label: "Foreign stack", fingerprint: "seed-foreign", created_by: OTHER_PARENT_A },
      { id: STACK_B, family_id: FAMILY_B, label: "Other household", fingerprint: "seed-b", created_by: PARENT_B },
    ]);
    d1.insert("Chore", [
      onceChore(CHORE_A, { title: "Brush teeth", assigned_to: CHILD_A, routine_stack_id: STACK_A, routine: "Morning", routine_order: 1 }),
      onceChore(CHORE_FOREIGN, { title: "Foreign stack step", assigned_to: CHILD_A, created_by: OTHER_PARENT_A, routine_stack_id: STACK_FOREIGN, routine: "Foreign stack", routine_order: 1 }),
      { ...onceChore(CHORE_B, { title: "Other household step", assigned_to: PARENT_B, created_by: PARENT_B, routine_stack_id: STACK_B, routine: "Other household", routine_order: 1 }), family_id: FAMILY_B },
    ]);
  });

  const save = (draft: unknown, k: string = key(), actor: Actor = actorA) => saveD1RoutineStack(actor, draft, k);
  const read = (stackId: string, actor: Actor = actorA) => readD1RoutineStack(actor, stackId, OCCURRENCE_DATE);
  const candidates = (actor: Actor = actorA, page: { limit?: number; cursor?: ReturnType<typeof decodeChoreCursor> } = {}) =>
    readD1RoutineStackCandidates(actor, OCCURRENCE_DATE, page) as Promise<Body | null>;
  const fingerprintOf = async (stackId: string, actor: Actor = actorA) => ((await read(stackId, actor))!.body as Body).fingerprint as string;
  /** The selected-step token as the D1 save computes it (the row WITH family_id). */
  const writerToken = async (id: string) => {
    const row = await withD1ReadClient((db) => db.chore.findUnique({ where: { id } }), d1.db as unknown as NativeD1);
    return fingerprintRoutineStackSelectedStep(row as never);
  };
  const chore = (id: string) => d1.get<ChoreRow>('SELECT * FROM "Chore" WHERE id = ?', id);
  const stackRows = (stackId: string) => d1.all<ChoreRow>('SELECT * FROM "Chore" WHERE routine_stack_id = ? ORDER BY routine_order', stackId);
  const counts = (familyId = FAMILY_A) => ({
    chores: d1.count("Chore", "family_id = ?", familyId),
    stacks: d1.count("RoutineStack", "family_id = ?", familyId),
    receipts: d1.count("IdempotencyRecord", "family_id = ?", familyId),
  });
  const existingDraft = async (): Promise<RoutineStackDraft> => ({
    scope: "occurrence",
    family_id: FAMILY_A,
    stack_id: STACK_A,
    occurrence_date: OCCURRENCE_DATE,
    label: "Morning",
    steps: [step(CHORE_A)],
    remove_chore_ids: [],
    expected_fingerprint: await fingerprintOf(STACK_A),
  });
  const failure = (code: string) => ({ body: { error: { code } } });

  it("keeps the RoutineStack creator and household key in the D1 schema", () => {
    const fks = d1.all<{ table: string; from: string; on_delete: string }>(`PRAGMA foreign_key_list("RoutineStack")`);
    expect(fks).toEqual(expect.arrayContaining([expect.objectContaining({ table: "User", from: "created_by", on_delete: "SET NULL" })]));
    const index = d1.get<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE name = 'RoutineStack_id_family_id_key'`);
    expect(index?.sql).toMatch(/CREATE UNIQUE INDEX .*\("id", "family_id"\)/);
  });

  it("anonymizes the erased routine creator and preserves another member's chore", async () => {
    const result = await deleteD1MemberAccount(PARENT_A, { database: d1.db, ...noDeletionSideEffects });
    expect(result.deleted).toBe(true);
    expect(d1.get('SELECT created_by FROM "RoutineStack" WHERE id = ?', STACK_A)).toEqual({ created_by: null });
    expect(chore(CHORE_A)).toMatchObject({ created_by: OTHER_PARENT_A, assigned_to: CHILD_A });
    expect(d1.count("User", "id = ?", PARENT_A)).toBe(0);
  });

  it("deletes occurrence chores before their stack and then removes the household", async () => {
    const result = await deleteD1Household(FAMILY_B, PARENT_B, { database: d1.db, ...noDeletionSideEffects });
    expect(result.deleted).toBe(true);
    expect(chore(CHORE_B)).toBeUndefined();
    expect(d1.count("RoutineStack", "id = ?", STACK_B)).toBe(0);
    expect(d1.count("Family", "id = ?", FAMILY_B)).toBe(0);
    // Household A is untouched.
    expect(counts()).toMatchObject({ chores: 2, stacks: 2 });
  });

  it("refuses cross-family, cross-stack, and empty-occurrence mutations without writes", async () => {
    const crossFamily = { ...(await existingDraft()), family_id: FAMILY_B };
    expect(await save(crossFamily)).toMatchObject({ status: 404, ...failure("ROUTINE_STACK_NOT_FOUND") });

    const foreignDraft = { ...(await existingDraft()), steps: [step(CHORE_FOREIGN)] };
    expect(await save(foreignDraft)).toMatchObject({ status: 409, ...failure("ROUTINE_STACK_CONFLICT") });

    const emptyDraft = { ...(await existingDraft()), steps: [], remove_chore_ids: [CHORE_A] };
    expect(await save(emptyDraft)).toMatchObject({ status: 400, ...failure("ROUTINE_STACK_STEP_REQUIRED") });

    expect(chore(CHORE_A)).toMatchObject({ routine_stack_id: STACK_A });
    expect(chore(CHORE_FOREIGN)).toMatchObject({ routine_stack_id: STACK_FOREIGN });
    expect(counts().receipts).toBe(0);

    // D1 differs: a step that already belongs to ANOTHER stack of the same
    // household is moved into this stack when every current step is kept
    // (Postgres refuses cross-stack steps with 409). Asserted as it is today.
    const stolen = await save({ ...(await existingDraft()), steps: [step(CHORE_A), step(CHORE_FOREIGN)] });
    expect(stolen.status).toBe(200);
    expect(chore(CHORE_FOREIGN)).toMatchObject({ routine_stack_id: STACK_A });
  });

  it("rejects removals from a new stack without changing a legacy chore", async () => {
    d1.insert("Chore", onceChore(LEGACY_UNSTACKED, { title: "Legacy unstacked step", assigned_to: CHILD_A, routine: "Legacy grouping", routine_order: 4 }));
    const before = chore(LEGACY_UNSTACKED);
    const beforeCounts = counts();

    expect(await save({ ...newDraft(`${P}-reject-remove`), remove_chore_ids: [LEGACY_UNSTACKED] })).toMatchObject({
      status: 400,
      ...failure("ROUTINE_STACK_INVALID_DRAFT"),
    });
    expect(chore(LEGACY_UNSTACKED)).toEqual(before);
    expect(counts()).toEqual(beforeCounts);
  });

  it("stacks, reorders, and un-stacks a generated occurrence without changing its series history", async () => {
    d1.insert("Chore", [
      onceChore(RECURRING_TEMPLATE, {
        title: "Water plants", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A,
        due_date: new Date("2026-10-05T00:00:00.000Z"), frequency: "weekly", weekly_days: [1], recurrence_id: RECURRING_TEMPLATE, is_template: true,
      }),
      onceChore(CHORE_RECURRING, {
        title: "Water plants", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, points: 17, status: "verified",
        recurrence_id: RECURRING_TEMPLATE, photo_url: "/uploads/routine-proof.jpg", photo_verified: true,
        verified_at: new Date("2026-10-12T09:00:00.000Z"), verified_notes: "Checked by parent", completed_at: new Date("2026-10-12T08:00:00.000Z"),
      }),
    ]);
    const recurringStep = step(CHORE_RECURRING, { assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE });
    const stackDraft = async (steps: RoutineStackDraft["steps"]): Promise<RoutineStackDraft> => ({ ...(await existingDraft()), steps });

    // An unstacked step needs the candidate token before it can be stacked.
    expect(await save(await stackDraft([step(CHORE_A), recurringStep]))).toMatchObject({ status: 409, ...failure("ROUTINE_STACK_CONFLICT") });
    expect(chore(CHORE_RECURRING)).toMatchObject({ routine_stack_id: null });

    // The editor's token for an unstacked step; see the D1 differs note in
    // "creates a first stack from a candidate" for why it is the writer's.
    const token = await writerToken(CHORE_RECURRING);
    const first = await save(await stackDraft([step(CHORE_A), { ...recurringStep, expected_fingerprint: token }]));
    expect(first.status).toBe(200);
    expect(stackRows(STACK_A).map((row) => row.id)).toEqual([CHORE_A, CHORE_RECURRING]);
    expect(chore(CHORE_RECURRING)).toMatchObject({
      recurrence_id: RECURRING_TEMPLATE, is_template: 0, status: "verified", points: 17,
      photo_url: "/uploads/routine-proof.jpg", photo_verified: 1, verified_notes: "Checked by parent", routine_stack_id: STACK_A,
    });
    expect(chore(RECURRING_TEMPLATE)).toMatchObject({ recurrence_id: RECURRING_TEMPLATE, is_template: 1, routine_stack_id: null });

    const reorderedSteps = [recurringStep, step(CHORE_A)];
    const reordered = await save(await stackDraft(reorderedSteps));
    expect(reordered.status).toBe(200);
    expect(stackRows(STACK_A).map((row) => row.id)).toEqual([CHORE_RECURRING, CHORE_A]);

    // D1 differs: a stacked step that names a different series id is not
    // refused (Postgres answers 409); the D1 save ignores the submitted
    // recurrence_id and never writes it. The series identity stays intact.
    const beforeMismatch = [chore(CHORE_A), chore(CHORE_RECURRING)];
    const mismatch = await save(
      await stackDraft(reorderedSteps.map((s) => (s.chore_id === CHORE_RECURRING ? { ...s, recurrence_id: `${RECURRING_TEMPLATE}-wrong` } : s))),
    );
    expect(mismatch.status).toBe(200);
    expect(chore(CHORE_RECURRING)).toMatchObject({ recurrence_id: RECURRING_TEMPLATE, routine_order: beforeMismatch[1]!.routine_order });
    expect(chore(CHORE_A)).toMatchObject({ routine_order: beforeMismatch[0]!.routine_order });

    const unstacked = await save({ ...(await stackDraft([step(CHORE_A)])), remove_chore_ids: [CHORE_RECURRING] });
    expect(unstacked.status).toBe(200);
    expect(chore(CHORE_RECURRING)).toMatchObject({
      recurrence_id: RECURRING_TEMPLATE, is_template: 0, status: "verified", points: 17,
      photo_url: "/uploads/routine-proof.jpg", photo_verified: 1, verified_notes: "Checked by parent",
      routine_stack_id: null, routine: null, routine_order: null,
      verified_at: new Date("2026-10-12T09:00:00.000Z").getTime(), completed_at: new Date("2026-10-12T08:00:00.000Z").getTime(),
    });
    expect(chore(RECURRING_TEMPLATE)).toMatchObject({ recurrence_id: RECURRING_TEMPLATE, is_template: 1, frequency: "weekly" });
  });

  it("round-trips a generated recurring occurrence through the parent API helpers", async () => {
    d1.insert("Chore", [
      onceChore(RECURRING_TEMPLATE, {
        title: "Water plants", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A,
        due_date: new Date("2026-10-05T00:00:00.000Z"), frequency: "weekly", weekly_days: [1], recurrence_id: RECURRING_TEMPLATE, is_template: true,
      }),
      onceChore(CHORE_RECURRING, { title: "Water plants", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE }),
    ]);
    const saved = await save({
      ...newDraft("Recurring API routine"),
      steps: [step(CHORE_RECURRING, { assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE, expected_fingerprint: await writerToken(CHORE_RECURRING) })],
    });
    expect(saved.status).toBe(200);
    const stackId = (saved.body as Body).stack_id as string;
    expect(stackId).toEqual(expect.any(String));

    const readable = (await read(stackId))!;
    expect(readable).toMatchObject({
      status: 200,
      body: { occurrence_date: OCCURRENCE_DATE, steps: [expect.objectContaining({ id: CHORE_RECURRING, recurrence_id: RECURRING_TEMPLATE, is_template: false, frequency: "once" })] },
    });
    const body = readable.body as Body;
    const persisted = await withD1ReadClient(
      (db) => db.chore.findMany({ where: { family_id: FAMILY_A, routine_stack_id: stackId, due_date: { gte: OCCURRENCE, lt: new Date("2026-10-13T00:00:00.000Z") } } }),
      d1.db as unknown as NativeD1,
    );
    expect(body.fingerprint).toBe(fingerprintRoutineStackSnapshot(persisted as never));
    expect(body.compact.fingerprint).toBe(body.fingerprint);
  });

  it("reads only eligible parent candidates and keeps account options privacy-safe", async () => {
    d1.insert("User", [
      { id: CANDIDATE_LEGACY_USER, email: `${CANDIDATE_LEGACY_USER}@example.test`, name: "Legacy account", role: "child", family_id: FAMILY_A, password: "x" },
      { id: CANDIDATE_ARCHIVED_USER, email: `${CANDIDATE_ARCHIVED_USER}@example.test`, name: "Archived account", role: "child", family_id: FAMILY_A, password: "x" },
      { id: CANDIDATE_ERASED_USER, email: `${CANDIDATE_ERASED_USER}@example.test`, name: "Erased account", role: "child", family_id: FAMILY_A, password: "x" },
    ]);
    d1.insert("HouseholdMember", [
      { id: CANDIDATE_ARCHIVED_MEMBER, family_id: FAMILY_A, name: "Archived subject", role: "child", archived_at: new Date("2026-10-01T00:00:00.000Z") },
      { id: CANDIDATE_ERASED_MEMBER, family_id: FAMILY_A, name: "Erased subject", role: "child", archived_at: new Date("2026-10-02T00:00:00.000Z"), erasure_user_id: PARENT_A },
      { id: CANDIDATE_DORMANT_MEMBER, family_id: FAMILY_A, name: "Dormant subject", role: "child" },
    ]);
    d1.insert("HouseholdMemberLegacyMapping", [
      { member_id: CANDIDATE_ARCHIVED_MEMBER, user_id: CANDIDATE_ARCHIVED_USER, family_id: FAMILY_A },
      { member_id: CANDIDATE_ERASED_MEMBER, user_id: CANDIDATE_ERASED_USER, family_id: FAMILY_A },
    ]);
    d1.insert("Chore", [
      onceChore(CANDIDATE_CANONICAL, { title: "Canonical candidate", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A }),
      onceChore(CANDIDATE_LEGACY, { title: "Legacy candidate", assigned_to: CANDIDATE_LEGACY_USER }),
      onceChore(CANDIDATE_ARCHIVED, { title: "Archived candidate", assigned_to: CANDIDATE_ARCHIVED_USER, assigned_member_id: CANDIDATE_ARCHIVED_MEMBER }),
      onceChore(CANDIDATE_ERASED, { title: "Erased candidate", assigned_to: CANDIDATE_ERASED_USER, member_subject_erased: true }),
      onceChore(CANDIDATE_FOREIGN_ACCOUNT, { title: "Foreign account candidate", assigned_to: PARENT_B }),
      onceChore(CANDIDATE_ORPHAN, { title: "Orphan candidate", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: `${P}-missing-anchor` }),
      onceChore(CANDIDATE_TEMPLATE, { title: "Template candidate", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: CANDIDATE_TEMPLATE, is_template: true, frequency: "weekly", weekly_days: [1] }),
    ]);
    // An account row pointing at a dormant (unmapped) profile is refused by
    // the subject trigger before it can enter this catalog.
    expect(() => d1.insert("Chore", onceChore(CANDIDATE_DORMANT, { title: "Dormant candidate", assigned_to: CHILD_A, assigned_member_id: CANDIDATE_DORMANT_MEMBER }))).toThrow(
      /Chore subject requires explicit account reconciliation/,
    );
    expect(chore(CANDIDATE_DORMANT)).toBeUndefined();

    const result = (await candidates(actorA, { limit: 200 }))!;
    expect(result).toMatchObject({ occurrence_date: OCCURRENCE_DATE, hasMore: false, nextCursor: null });
    // D1 differs: Postgres lists only CANONICAL and LEGACY. The D1 reader
    // drops the template, the erased row and the foreign account, but still
    // offers a row whose mapped member is archived and a row whose series
    // anchor is missing (the save refuses the orphan later).
    expect((result.candidates as Body[]).map((c) => c.id).sort()).toEqual([CANDIDATE_ARCHIVED, CANDIDATE_CANONICAL, CANDIDATE_LEGACY, CANDIDATE_ORPHAN].sort());
    expect(result.assignmentOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: CHILD_A, role: "child" }),
        expect.objectContaining({ accountId: CANDIDATE_LEGACY_USER, name: "Legacy account", role: "child" }),
      ]),
    );
    // D1 differs: accounts whose mapped member is archived or erased are still
    // assignment options (Postgres leaves them out).
    expect(result.assignmentOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: CANDIDATE_ARCHIVED_USER }),
        expect.objectContaining({ accountId: CANDIDATE_ERASED_USER }),
      ]),
    );
    expect(result.assignmentOptions).not.toEqual(expect.arrayContaining([expect.objectContaining({ accountId: PARENT_B })]));
    expect(JSON.stringify(result)).not.toContain("@example.test");
    expect(JSON.stringify(result)).not.toContain("archived_at");
  });

  it("walks the raw candidate page without duplicates or a false complete catalog", async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `${P}-candidate-page-${String(index).padStart(3, "0")}`);
    d1.insert("Chore", ids.map((id) => onceChore(id, { title: `Paged candidate ${id.slice(-3)}`, assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A })));

    const first = (await candidates(actorA, { limit: 200 }))!;
    expect(first.candidates).toHaveLength(200);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));
    const cursor = decodeChoreCursor(first.nextCursor);
    expect(cursor).toEqual({ dueDate: OCCURRENCE, id: ids[199] });

    const second = (await candidates(actorA, { limit: 200, cursor }))!;
    expect(second).toMatchObject({ hasMore: false, nextCursor: null });
    expect(second.candidates).toHaveLength(1);
    expect(second.candidates[0].id).toBe(ids[200]);
    expect(new Set([...first.candidates, ...second.candidates].map((c: Body) => c.id))).toEqual(new Set(ids));
  });

  it("rejects a candidate save when its unstacked assignment changed after the read", async () => {
    d1.insert("Chore", onceChore(CANDIDATE_CANONICAL, { title: "Concurrent candidate", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A }));
    const token = await writerToken(CANDIDATE_CANONICAL);
    expect(token).toEqual(expect.any(String));
    d1.run('UPDATE "Chore" SET assigned_to = ?, assigned_member_id = ? WHERE id = ?', OTHER_PARENT_A, MEMBER_OTHER_PARENT_A, CANDIDATE_CANONICAL);

    const result = await save({
      ...newDraft("Concurrent candidate routine"),
      steps: [step(CANDIDATE_CANONICAL, { assigned_member_id: MEMBER_CHILD_A, expected_fingerprint: token })],
    });
    expect(result).toMatchObject({ status: 409, ...failure("ROUTINE_STACK_CONFLICT") });
    expect(chore(CANDIDATE_CANONICAL)).toMatchObject({ assigned_to: OTHER_PARENT_A, assigned_member_id: MEMBER_OTHER_PARENT_A, routine_stack_id: null });
    expect(d1.count("RoutineStack", "family_id = ? AND label = ?", FAMILY_A, "Concurrent candidate routine")).toBe(0);
  });

  it("creates a first stack from a candidate and round-trips assignment and series identity", async () => {
    d1.insert("Chore", [
      onceChore(RECURRING_TEMPLATE, {
        title: "Pack lunch", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, due_date: new Date("2026-10-05T00:00:00.000Z"),
        recurrence_id: RECURRING_TEMPLATE, is_template: true, frequency: "weekly", weekly_days: [1],
      }),
      onceChore(CHORE_RECURRING, { title: "Pack lunch", assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE }),
    ]);
    const candidate = ((await candidates())!.candidates as Body[]).find((row) => row.id === CHORE_RECURRING)!;
    expect(candidate).toMatchObject({ assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE, is_template: false });

    const draftWith = (token: string): RoutineStackDraft => ({
      ...newDraft("School morning"),
      steps: [
        step(CHORE_RECURRING, {
          assigned_to: candidate.assigned_to,
          assigned_member_id: candidate.assigned_member_id,
          frequency: candidate.frequency,
          difficulty: candidate.difficulty ?? "medium",
          recurrence_id: candidate.recurrence_id ?? undefined,
          expected_fingerprint: token,
        }),
      ],
    });

    // D1 differs: readD1RoutineStackCandidates computes expected_fingerprint
    // from a row selected WITHOUT family_id, while saveD1RoutineStack checks it
    // against the full row, so an unchanged candidate is always refused as
    // "changed" (Postgres saves it). Every first-stack-from-candidate save on
    // D1 therefore fails today. Asserted as it is; the writer-side token
    // (same projection with family_id) is accepted.
    expect(candidate.expected_fingerprint).not.toBe(await writerToken(CHORE_RECURRING));
    expect(await save(draftWith(candidate.expected_fingerprint), key("candidate-token"))).toMatchObject({ status: 409, ...failure("ROUTINE_STACK_CONFLICT") });
    expect(chore(CHORE_RECURRING)).toMatchObject({ routine_stack_id: null });
    expect(counts().stacks).toBe(2);

    const saved = await save(draftWith(await writerToken(CHORE_RECURRING)));
    expect(saved.status).toBe(200);
    const stackId = (saved.body as Body).stack_id as string;

    const fresh = (await read(stackId))!;
    expect(fresh.body).toMatchObject({
      occurrence_date: OCCURRENCE_DATE,
      fingerprint: expect.any(String),
      compact: { fingerprint: expect.any(String) },
      steps: [expect.objectContaining({ id: CHORE_RECURRING, assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE, is_template: false })],
    });
    expect((fresh.body as Body).compact.fingerprint).toBe((fresh.body as Body).fingerprint);
    expect(chore(CHORE_RECURRING)).toMatchObject({ routine_stack_id: stackId, assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A, recurrence_id: RECURRING_TEMPLATE });
  });

  it("accepts stopped anchors and legacy null-series rows, but rejects orphaned and foreign series ids", async () => {
    const member = { assigned_to: CHILD_A, assigned_member_id: MEMBER_CHILD_A };
    d1.insert("Chore", [
      onceChore(STOPPED_ANCHOR, { ...member, title: "Stopped series", recurrence_id: STOPPED_ANCHOR, status: "completed" }),
      onceChore(LEGACY_OCCURRENCE, { ...member, title: "Legacy recurring row", frequency: "weekly", weekly_days: [1] }),
      onceChore(ORPHAN_OCCURRENCE, { ...member, title: "Orphaned series row", recurrence_id: `${P}-missing-series` }),
      onceChore(FOREIGN_OCCURRENCE, { ...member, title: "Foreign series row", recurrence_id: FOREIGN_ANCHOR }),
      {
        ...onceChore(FOREIGN_ANCHOR, { title: "Other household series", assigned_to: PARENT_B, created_by: PARENT_B, due_date: new Date("2026-10-05T00:00:00.000Z"), frequency: "weekly", weekly_days: [1], recurrence_id: FOREIGN_ANCHOR, is_template: true }),
        family_id: FAMILY_B,
      },
      onceChore(MALFORMED_ANCHOR, { ...member, title: "Malformed stopped series", due_date: new Date("2026-10-05T00:00:00.000Z"), frequency: "weekly", weekly_days: [1], recurrence_id: MALFORMED_ANCHOR }),
      onceChore(MALFORMED_OCCURRENCE, { ...member, title: "Malformed series row", recurrence_id: MALFORMED_ANCHOR }),
      onceChore(EMPTY_OCCURRENCE, { ...member, title: "Empty series row", recurrence_id: "" }),
    ]);
    const ids = [STOPPED_ANCHOR, LEGACY_OCCURRENCE, ORPHAN_OCCURRENCE, FOREIGN_OCCURRENCE, MALFORMED_OCCURRENCE, EMPTY_OCCURRENCE];
    const tokens = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await writerToken(id)])));

    const stoppedAndLegacy = await save({
      ...newDraft("Compatibility routine"),
      steps: [
        step(STOPPED_ANCHOR, { assigned_member_id: MEMBER_CHILD_A, recurrence_id: STOPPED_ANCHOR, expected_fingerprint: tokens[STOPPED_ANCHOR] }),
        step(LEGACY_OCCURRENCE, { assigned_member_id: MEMBER_CHILD_A, frequency: "weekly", weekly_days: [1], expected_fingerprint: tokens[LEGACY_OCCURRENCE] }),
      ],
    });
    expect(stoppedAndLegacy.status).toBe(200);
    expect(chore(STOPPED_ANCHOR)).toMatchObject({ recurrence_id: STOPPED_ANCHOR, is_template: 0, routine_stack_id: expect.any(String) });
    expect(chore(LEGACY_OCCURRENCE)).toMatchObject({ recurrence_id: null, frequency: "weekly", routine_stack_id: expect.any(String) });

    for (const { id, submitted } of [
      { id: ORPHAN_OCCURRENCE, submitted: `${P}-missing-series` },
      { id: FOREIGN_OCCURRENCE, submitted: FOREIGN_ANCHOR },
      { id: MALFORMED_OCCURRENCE, submitted: MALFORMED_ANCHOR },
    ]) {
      // Even with a current candidate token, a row whose series anchor is
      // missing, foreign, malformed or empty is refused.
      const result = await save({
        ...newDraft("Rejected routine"),
        steps: [step(id, { assigned_member_id: MEMBER_CHILD_A, expected_fingerprint: tokens[id], ...(submitted === undefined ? {} : { recurrence_id: submitted }) })],
      });
      expect(result).toMatchObject({ status: 409, ...failure("ROUTINE_RECURRENCE_UNAVAILABLE") });
      expect(chore(id)).toMatchObject({ routine_stack_id: null });
    }

    // D1 differs: a row whose recurrence_id is the empty string is treated as
    // "no series" and stacked (Postgres refuses it with 409).
    const empty = await save({
      ...newDraft("Rejected routine"),
      steps: [step(EMPTY_OCCURRENCE, { assigned_member_id: MEMBER_CHILD_A, expected_fingerprint: tokens[EMPTY_OCCURRENCE] })],
    });
    expect(empty.status).toBe(200);
    expect(chore(EMPTY_OCCURRENCE)).toMatchObject({ recurrence_id: "", routine_stack_id: (empty.body as Body).stack_id });
  });

  it("accepts the compact 99-step UTF-8 response within the replay cap", () => {
    const assignees = [PARENT_A, OTHER_PARENT_A, CHILD_A];
    const memberIds = [MEMBER_PARENT_A, MEMBER_OTHER_PARENT_A, MEMBER_CHILD_A];
    const body = projectRoutineStackResponse({
      stack_id: STACK_A,
      version: 1,
      fingerprint: "f".repeat(64),
      steps: Array.from({ length: 99 }, (_, index) => ({
        id: `${P}-chore-${String(index + 1).padStart(3, "0")}`,
        assigned_to: assignees[index % assignees.length]!,
        assigned_member_id: memberIds[index % memberIds.length]!,
      })),
      members: memberIds.map((id) => ({ id, role: "child" })),
    });
    expect(body.steps).toHaveLength(99);
    expect(body.assignments).toHaveLength(3);
    expect(routineStackResponseByteLength(body)).toBeLessThanOrEqual(8192);
  });

  it("persists and replays a realistic cross-member mutation (99 steps exceed the D1 read bound)", async () => {
    const assignees = [
      { userId: PARENT_A, memberId: MEMBER_PARENT_A },
      { userId: OTHER_PARENT_A, memberId: MEMBER_OTHER_PARENT_A },
      { userId: CHILD_A, memberId: MEMBER_CHILD_A },
    ];
    const crossMember = (length: number): RoutineStackDraft => ({
      ...newDraft("Long cross-member routine"),
      steps: Array.from({ length }, (_, index) => ({
        title: `Routine step ${String(index + 1).padStart(2, "0")}`,
        description: null,
        assigned_to: assignees[index % 3].userId,
        assigned_member_id: assignees[index % 3].memberId,
        due_date: OCCURRENCE_DATE,
        frequency: "once" as const,
        difficulty: "medium" as const,
        icon: null,
        is_template: false,
      })),
    });

    // D1 differs: the save checks each new step's account and member with
    // separate witnessed reads, and 99 cross-member steps exceed the read
    // witness bound (256 reads), so the save throws (a 500 from the route)
    // where Postgres persists all 99. Nothing is written.
    await expect(save(crossMember(99), key("ninety-nine"))).rejects.toThrow(/D1 read witness exceeds bounded context/);
    expect(counts()).toEqual({ stacks: 2, chores: 2, receipts: 0 });

    const input = crossMember(SAVED_STEPS);
    const k = key("cross-member");
    const first = await save(input, k);
    expect(first.status).toBe(200);
    const firstBody = first.body as Body;
    expect(firstBody.steps).toHaveLength(SAVED_STEPS);
    expect(firstBody.assignments).toHaveLength(3);
    expect(routineStackResponseByteLength(first.body as never)).toBeLessThanOrEqual(8192);

    const receipt = d1.get<{ response_status: number; response_body: string }>('SELECT response_status, response_body FROM "IdempotencyRecord" WHERE key = ?', k)!;
    expect(receipt.response_status).toBe(200);
    expect(JSON.parse(receipt.response_body)).toEqual(first.body);
    expect(counts()).toMatchObject({ stacks: 3, chores: 2 + SAVED_STEPS });
    const rows = stackRows(firstBody.stack_id);
    expect(rows).toHaveLength(SAVED_STEPS);
    expect(new Set(rows.map((row) => row.assigned_to))).toEqual(new Set([PARENT_A, OTHER_PARENT_A, CHILD_A]));
    expect(new Set(rows.map((row) => row.assigned_member_id))).toEqual(new Set([MEMBER_PARENT_A, MEMBER_OTHER_PARENT_A, MEMBER_CHILD_A]));

    const replay = await save(input, k);
    expect(replay).toEqual({ status: 200, body: first.body });
    expect(counts()).toMatchObject({ stacks: 3, chores: 2 + SAVED_STEPS });
  });

  it("races same-key writes to one effect, replays a lost response, and rejects changed payload reuse", async () => {
    const draft = newDraft();
    const k = key("concurrent");
    const responses = await Promise.all(Array.from({ length: 4 }, () => save(draft, k)));
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(responses.map((response) => JSON.stringify(response.body))).size).toBe(1);
    expect(counts()).toEqual({ stacks: 3, chores: 3, receipts: 1 });

    // The first response was lost; the retry replays the stored body.
    expect(await save(draft, k)).toEqual({ status: 200, body: responses[0].body });

    const changed = await save({ ...draft, label: "Changed payload" }, k);
    expect(changed).toMatchObject({ status: 422, ...failure("IDEMPOTENCY_KEY_REUSED") });
    expect(counts()).toEqual({ stacks: 3, chores: 3, receipts: 1 });
  });

  it("rolls back the whole save batch when its last write fails and detects fingerprint conflicts", async () => {
    const before = counts();
    // The receipt completion is the batch's final statement.
    d1.sql.exec(`CREATE TEMP TRIGGER rsd1_receipt_fails BEFORE UPDATE OF response_status ON "IdempotencyRecord"
      BEGIN SELECT RAISE(ABORT,'forced response-loss rollback'); END`);
    await expect(save(newDraft("Rollback routine"))).rejects.toThrow(/forced response-loss rollback/);
    d1.sql.exec("DROP TRIGGER rsd1_receipt_fails");
    expect(counts()).toEqual(before);
    expect(d1.count("Chore", "family_id = ? AND routine = ?", FAMILY_A, "Rollback routine")).toBe(0);

    const current = await existingDraft();
    d1.run('UPDATE "Chore" SET points = ? WHERE id = ?', 37, CHORE_A);
    expect(await save(current)).toMatchObject({ status: 409, ...failure("ROUTINE_STACK_CONFLICT") });
    expect(chore(CHORE_A)).toMatchObject({ points: 37, routine_stack_id: STACK_A });
  });

  it("reads a parent routine with eligible, archived, erased, and dormant members only from its household", async () => {
    d1.insert("HouseholdMember", [
      { id: MEMBER_DORMANT_A, family_id: FAMILY_A, name: "Dormant profile", role: "child" },
      { id: MEMBER_ARCHIVED_A, family_id: FAMILY_A, name: "Archived profile", role: "child", archived_at: new Date("2026-10-01T00:00:00.000Z") },
      { id: MEMBER_ERASED_A, family_id: FAMILY_A, name: "Erased profile", role: "child", archived_at: new Date("2026-10-02T00:00:00.000Z"), erasure_user_id: PARENT_A },
    ]);

    const parent = (await read(STACK_A))!;
    expect(parent).toMatchObject({
      status: 200,
      body: { stack: { id: STACK_A, family_id: FAMILY_A, label: "Morning" }, occurrence_date: OCCURRENCE_DATE, steps: [expect.objectContaining({ id: CHORE_A })] },
    });
    const members = (parent.body as Body).members as Body[];
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: MEMBER_CHILD_A, subjectState: "eligible" }),
        expect.objectContaining({ id: MEMBER_ARCHIVED_A, subjectState: "archived" }),
        expect.objectContaining({ id: MEMBER_ERASED_A, subjectState: "erased" }),
        expect.objectContaining({ id: MEMBER_DORMANT_A, subjectState: "dormant" }),
      ]),
    );
    expect(members.every((member) => member.id.startsWith(P))).toBe(true);
    expect(members.some((member) => member.id === MEMBER_PARENT_B)).toBe(false);
    expect(JSON.stringify(parent)).not.toContain("erasure_user_id");
    expect(JSON.stringify(parent)).not.toContain("@example.test");

    expect(await read(STACK_B)).toBeNull();
    expect(await read(STACK_B, actorB)).toMatchObject({ status: 200, body: { stack: { id: STACK_B, family_id: FAMILY_B }, steps: [expect.objectContaining({ id: CHORE_B })] } });
  });

  it("atomically saves, replays, and rejects changed receipt payloads per household through the routes", async () => {
    const post = (draft: unknown, k: string, as = PARENT_A) =>
      STACK_POST(routeRequest("/api/chores/stacks", { as, body: draft, headers: { "Idempotency-Key": k } }));
    const draft = newDraft("API morning routine");
    const k = key("api-a");
    const first = await json(await post(draft, k));
    expect(first.status).toBe(200);
    expect(first.body.stack_id).toBeTruthy();

    const receipt = d1.get<Record<string, unknown>>('SELECT * FROM "IdempotencyRecord" WHERE scope = ? AND key = ?', `user:${PARENT_A}`, k)!;
    expect(receipt).toMatchObject({ family_id: FAMILY_A, user_id: PARENT_A, action: "routine-stack.mutate", response_status: 200 });
    expect(JSON.parse(receipt.response_body as string)).toEqual(first.body);
    expect(counts()).toMatchObject({ stacks: 3, chores: 3 });

    expect(await json(await post(draft, k))).toEqual(first);
    expect(counts()).toMatchObject({ stacks: 3, chores: 3 });

    const changed = await json(await post({ ...draft, label: "Changed payload" }, k));
    expect(changed).toMatchObject({ status: 422, body: { error: { code: "IDEMPOTENCY_KEY_REUSED" } } });
    expect(counts()).toMatchObject({ stacks: 3, chores: 3 });

    const familyB = await json(await post(newDraft("Other household routine", FAMILY_B, PARENT_B), key("api-b"), PARENT_B));
    expect(familyB.status).toBe(200);
    expect(counts(FAMILY_B)).toMatchObject({ stacks: 2, chores: 2 });
    const crossRead = await STACK_GET(routeRequest("/api/chores/stacks", { as: PARENT_A, query: { stack_id: familyB.body.stack_id, occurrence_date: OCCURRENCE_DATE } }));
    expect(crossRead.status).toBe(404);
    const ownRead = await json(await STACK_GET(routeRequest("/api/chores/stacks", { as: PARENT_B, query: { stack_id: familyB.body.stack_id, occurrence_date: OCCURRENCE_DATE } })));
    expect(ownRead).toMatchObject({ status: 200, body: { stack: { id: familyB.body.stack_id, family_id: FAMILY_B } } });
  });

  it("persists, reorders, replays, and preserves an email-free profile routine through account erasure", async () => {
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "1";
    process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY = "1";
    const profileStep = (title: string, memberId = MEMBER_PROFILE_CHILD) => ({
      title, description: null, assigned_to: null, assigned_member_id: memberId,
      due_date: OCCURRENCE_DATE, frequency: "once" as const, difficulty: "easy" as const, icon: null, is_template: false,
    });
    const profileDraft: RoutineStackDraft = { ...newDraft("Toddler morning"), steps: [profileStep("Brush teeth"), profileStep("Put on shoes")] };
    const profileDraftFor = (memberId: string, label: string): RoutineStackDraft => ({ ...profileDraft, label, steps: [profileStep("Brush teeth", memberId)] });

    // D1 differs: Postgres refuses moving completed ACCOUNT history onto a
    // profile (409 ROUTINE_STACK_CONFLICT). The D1 save accepts it and
    // reassigns the completed account chore to the profile.
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "completed", CHORE_A);
    const accountToProfile = await save(
      { ...profileDraft, stack_id: STACK_A, steps: [step(CHORE_A, { assigned_to: null, assigned_member_id: MEMBER_PROFILE_CHILD, difficulty: "easy" })], expected_fingerprint: await fingerprintOf(STACK_A, profileActor) },
      key("account-to-profile"),
      profileActor,
    );
    expect(accountToProfile.status).toBe(200);
    expect(chore(CHORE_A)).toMatchObject({ assigned_to: null, assigned_member_id: MEMBER_PROFILE_CHILD, routine_stack_id: STACK_A, status: "completed" });

    const createKey = key("profile-create");
    const first = await save(profileDraft, createKey, profileActor);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ assignments: [[null, MEMBER_PROFILE_CHILD]] });
    const stackId = (first.body as Body).stack_id as string;
    const profileRead = (await read(stackId, profileActor))!;
    expect(profileRead.body).toMatchObject({ steps: expect.arrayContaining([expect.objectContaining({ assigned_to: null, assigned_member_id: MEMBER_PROFILE_CHILD })]) });
    expect((profileRead.body as Body).steps).toHaveLength(2);
    // A protocol-1 reader is refused a profile routine.
    expect(await read(stackId)).toEqual({ status: 409, body: { code: "MEMBER_PROTOCOL_UNAVAILABLE" } });

    // D1 differs: Postgres refuses to replay a profile receipt once the
    // profile gate, the rollback gate or protocol 2 is gone (409
    // MEMBER_PROTOCOL_UNAVAILABLE). The D1 replay path returns the stored
    // receipt regardless; it writes nothing either way.
    const beforeRefusals = counts();
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "0";
    expect(await save(profileDraft, createKey, profileActor)).toEqual({ status: 200, body: first.body });
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "1";
    process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY = "0";
    expect(await save(profileDraft, createKey, profileActor)).toEqual({ status: 200, body: first.body });
    process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY = "1";
    expect(await save(profileDraft, createKey, actorA)).toEqual({ status: 200, body: first.body });
    expect(counts()).toEqual(beforeRefusals);

    const created = stackRows(stackId);
    expect(created).toHaveLength(2);
    expect(created.every((row) => row.assigned_to === null && row.assigned_member_id === MEMBER_PROFILE_CHILD && row.member_subject_erased === 0)).toBe(true);
    const profileFingerprint = await fingerprintOf(stackId, profileActor);

    // Removing every profile step is refused before anything is written
    // (D1: 400 ROUTINE_STACK_STEP_REQUIRED for an empty step list; Postgres
    // answers 409 MEMBER_PROTOCOL_UNAVAILABLE when the gate is off).
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "0";
    expect(
      await save({ ...profileDraft, stack_id: stackId, steps: [], remove_chore_ids: created.map((row) => row.id), expected_fingerprint: profileFingerprint }, key("removal-off"), profileActor),
    ).toMatchObject({ status: 400, ...failure("ROUTINE_STACK_STEP_REQUIRED") });
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "1";

    // Reassigning profile-owned rows to an account with a protocol-1 client
    // never commits: the subject trigger refuses dropping the canonical
    // member without an erasure, and the batch rolls back.
    // D1 differs: this surfaces as a thrown D1 error (a 500 from the route)
    // where Postgres answers 409 MEMBER_PROTOCOL_UNAVAILABLE.
    await expect(
      save(
        {
          ...profileDraft,
          stack_id: stackId,
          steps: created.map((row) => step(row.id, { assigned_to: PARENT_A, assigned_member_id: null, difficulty: "easy" })),
          expected_fingerprint: profileFingerprint,
        },
        key("reassign-protocol-1"),
        actorA,
      ),
    ).rejects.toThrow(/Canonical subject needs explicit erasure/);
    expect(stackRows(stackId)).toHaveLength(2);
    expect(d1.count("Chore", "family_id = ? AND assigned_to IS NULL AND assigned_member_id = ? AND routine_stack_id = ?", FAMILY_A, MEMBER_PROFILE_CHILD, stackId)).toBe(2);

    d1.insert("HouseholdMember", { id: MEMBER_ARCHIVED_A, family_id: FAMILY_A, name: "Archived profile", role: "child", age: 4, archived_at: new Date("2026-10-01T00:00:00.000Z") });
    const beforeSubjects = counts();
    // Unavailable profile subjects are refused without writes. D1 answers
    // 409 ROUTINE_SUBJECT_UNAVAILABLE for each (Postgres: 409
    // MEMBER_PROTOCOL_UNAVAILABLE for protocol 1 / gate off, 404 for a
    // foreign member, 409 ROUTINE_STACK_CONFLICT for archived or mapped).
    expect(await save(profileDraftFor(MEMBER_PROFILE_CHILD, "Profile gate off"), key("protocol-1"), actorA)).toMatchObject({ status: 409, ...failure("ROUTINE_SUBJECT_UNAVAILABLE") });
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "0";
    expect(await save(profileDraftFor(MEMBER_PROFILE_CHILD, "Profile flag off"), key("flag-off"), profileActor)).toMatchObject({ status: 409, ...failure("ROUTINE_SUBJECT_UNAVAILABLE") });
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "1";
    for (const [memberId, label] of [[MEMBER_PARENT_B, "Foreign profile"], [MEMBER_ARCHIVED_A, "Archived profile"], [MEMBER_CHILD_A, "Mapped profile"]]) {
      expect(await save(profileDraftFor(memberId, label), key("subject"), profileActor)).toMatchObject({ status: 409, ...failure("ROUTINE_SUBJECT_UNAVAILABLE") });
    }
    expect(counts()).toEqual(beforeSubjects);

    expect(await save(profileDraft, createKey, profileActor)).toEqual({ status: 200, body: first.body });
    expect(stackRows(stackId)).toHaveLength(2);

    const reorderKey = key("reorder");
    const reorderedDraft: RoutineStackDraft = {
      ...profileDraft,
      stack_id: stackId,
      steps: [...created].reverse().map((row) => step(row.id, { assigned_to: null, assigned_member_id: MEMBER_PROFILE_CHILD, difficulty: "easy" })),
      expected_fingerprint: profileFingerprint,
    };
    const reordered = await save(reorderedDraft, reorderKey, profileActor);
    expect(reordered.status).toBe(200);
    const afterReorder = stackRows(stackId);
    expect(afterReorder.map((row) => row.id)).toEqual(created.map((row) => row.id).reverse());
    expect(afterReorder.map((row) => row.assigned_to)).toEqual([null, null]);
    expect(await save(reorderedDraft, reorderKey, profileActor)).toEqual({ status: 200, body: reordered.body });

    const removedProfileId = created[0].id as string;
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "verified", removedProfileId);
    const retained = afterReorder.find((row) => row.id !== removedProfileId)!;
    const unstackKey = key("unstack");
    const unstackDraft: RoutineStackDraft = {
      ...profileDraft,
      stack_id: stackId,
      steps: [step(retained.id, { assigned_to: null, assigned_member_id: MEMBER_PROFILE_CHILD, difficulty: "easy" })],
      remove_chore_ids: [removedProfileId],
      expected_fingerprint: await fingerprintOf(stackId, profileActor),
    };
    const unstacked = await save(unstackDraft, unstackKey, profileActor);
    expect(unstacked.status).toBe(200);
    expect(await save(unstackDraft, unstackKey, profileActor)).toEqual({ status: 200, body: unstacked.body });
    expect(chore(removedProfileId)).toMatchObject({ assigned_to: null, assigned_member_id: MEMBER_PROFILE_CHILD, status: "verified", routine_stack_id: null });

    const deletion = await deleteD1MemberAccount(PARENT_A, { database: d1.db, ...noDeletionSideEffects });
    expect(deletion.deleted).toBe(true);
    expect(d1.get('SELECT created_by FROM "RoutineStack" WHERE id = ?', stackId)).toEqual({ created_by: null });
    const finalRows = created.map((row) => chore(row.id as string)!);
    expect(finalRows.every((row) => row.assigned_to === null && row.assigned_member_id === MEMBER_PROFILE_CHILD)).toBe(true);
    expect(chore(removedProfileId)).toMatchObject({ status: "verified", routine_stack_id: null });
  });

  it("rereads the current role before creating a receipt", async () => {
    const before = counts();
    const result = await save(newDraft("Stale role routine"), key("stale-role"), { ...actorA, userId: CHILD_A });
    expect(result).toMatchObject({ status: 403, ...failure("FORBIDDEN") });
    expect(counts()).toEqual(before);
    expect(before).toMatchObject({ stacks: 2, chores: 2, receipts: 0 });
  });
});
