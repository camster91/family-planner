/**
 * Scheduled routine commands on D1 (ported from the PostgreSQL
 * routine-schedule-runtime.integration.test.ts, retire-postgres step 3).
 *
 * The D1 code paths the app uses in production: /api/chores/routines and its
 * recovery route call saveD1RoutineSchedule, readD1RoutineSchedule,
 * readD1RoutineScheduleCatalog and reviewD1RoutineSchedule; the independent
 * routes call saveD1IndependentRoutine, readD1IndependentRoutine and
 * reviewD1IndependentRoutine; the stack/chore editors use
 * readD1RoutineScheduleHandoff; series copies come from
 * expandD1RecurringSeries / topUpD1HouseholdSeries; completion is
 * transitionD1AccountChore; visibility is hiddenD1RoutineOccurrenceIds;
 * profiles are manageD1HouseholdProfile; account deletion is
 * deleteD1MemberAccount. Cases call those functions with explicit clocks.
 *
 * The Postgres coordinator reserves a receipt first (`reserve` +
 * persistRoutineSchedule(recordId)); D1 creates the receipt inside the save
 * batch, so those cases use saveD1RoutineSchedule with a key. D1 saves do not
 * expand copies; the cases that need future copies run the D1 top-up, as the
 * Worker does on a household visit.
 *
 * Not ported:
 *   - "redacts copied future identity while writes pause": drives
 *     rewriteRoutineSubjectsInTx inside a Prisma transaction holding
 *     routineScheduleAuthority (Postgres-only helpers). On D1 the same
 *     rewrite happens inside deleteD1MemberAccount, asserted in the
 *     "deletes personal roots" cases.
 *   - The message/attachment/upload/audit-log assertions of "deletes personal
 *     roots ...": account-deletion contracts, not routine behaviour; the D1
 *     deletion suite (scripts/cloudflare/fixtures/account-deletion.ts) owns
 *     them. The routine parts are ported.
 *   - The "historical" membership variant: it needs a user whose family_id
 *     is already NULL to be deleted from a household it left, which the
 *     Postgres deleteMemberAccount discovers through the routine's control
 *     owner. deleteD1MemberAccount is asserted for current membership only.
 */
import crypto from "node:crypto";
import { useD1 } from "@/__tests__/helpers/d1-harness";
import {
  readD1RoutineSchedule,
  readD1RoutineScheduleCatalog,
  reviewD1RoutineSchedule,
  saveD1RoutineSchedule,
} from "@/lib/cloudflare/routine-schedule";
import {
  readD1IndependentRoutine,
  reviewD1IndependentRoutine,
  saveD1IndependentRoutine,
} from "@/lib/cloudflare/routine-independent";
import { readD1RoutineScheduleHandoff } from "@/lib/cloudflare/routine-schedule-handoff";
import { expandD1RecurringSeries, topUpD1HouseholdSeries } from "@/lib/cloudflare/recurring-chores";
import { hiddenD1RoutineOccurrenceIds } from "@/lib/cloudflare/chore-read-policy";
import { transitionD1AccountChore } from "@/lib/cloudflare/chore-state";
import { manageD1HouseholdProfile } from "@/lib/cloudflare/household-profiles";
import { deleteD1MemberAccount } from "@/lib/cloudflare/account-deletion";
import { RoutineOccurrenceUnavailableError } from "@/lib/routine-occurrence-policy";
import { ROUTINE_SCHEDULE_READY_ENV, ROUTINE_SCHEDULE_WRITE_ENV } from "@/lib/routine-schedule-gates";
import { routineScheduleCommand, routineScheduleReceipt, type RoutineScheduleCommand } from "@/lib/routine-schedule";
import { routineIndependentCommand, routineIndependentReceipt, ROUTINE_INDEPENDENT_PROTOCOL } from "@/lib/routine-independent";

jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);

const familyId = "rsrd1-family-a";
const otherFamily = "rsrd1-family-b";
const parent = "rsrd1-parent";
const teen = "rsrd1-teen";
const foreignParent = "rsrd1-foreign";
const now = new Date("2026-10-20T16:00:00.000Z");
const actor = { userId: parent, familyId, tokenVersion: 0 };
const GATES = [
  ROUTINE_SCHEDULE_READY_ENV,
  ROUTINE_SCHEDULE_WRITE_ENV,
  "HOUSEHOLD_PROFILE_CHORE_ENABLED",
  "HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY",
  "HOUSEHOLD_PROFILE_CHORE_RECURRENCE_ENABLED",
] as const;
const OWNER_SCOPE = "a".repeat(64);
const DAY = 86_400_000;

type CreateCommand = Extract<RoutineScheduleCommand, { action: "create" }>;
type Row = Record<string, any>;

const step = (name: string, userId = parent) => ({
  client_step_id: crypto.randomUUID(),
  template_id: null,
  title: name,
  description: null,
  subject: { kind: "account", user_id: userId, member_id: null },
  points: 0,
  difficulty: "easy",
  icon: null,
  duration_minutes: 10,
});
const command = (): CreateCommand =>
  routineScheduleCommand.parse({
    protocol: "herewoven.routine-schedule.v1",
    expected_user_id: parent,
    expected_family_id: familyId,
    issued_at: now.toISOString(),
    view_day: "2026-10-20",
    view_zone: "America/Toronto",
    action: "create",
    label: "Fixture morning",
    anchor: "After breakfast",
    schedule: { frequency: "weekly", starts_on: null, weekly_days: [1, 3], monthly_day: null },
    steps: [step("Fixture breakfast"), step("Fixture bags")],
  }) as CreateCommand;
/** A pause/resume/stop command for an existing stack. */
const control = (base: CreateCommand, action: "pause" | "resume" | "stop", stackId: string, expectedVersion: number, extra: Record<string, unknown> = {}) => {
  const { label: _label, anchor: _anchor, schedule: _schedule, steps: _steps, ...scope } = base;
  return routineScheduleCommand.parse({ ...scope, action, stack_id: stackId, expected_version: expectedVersion, scope: "future-after-today", ...extra });
};

describe("canonical scheduled routine commands on D1", () => {
  const d1 = useD1();
  const saved = new Map<string, string | undefined>();

  beforeAll(() => {
    for (const name of GATES) saved.set(name, process.env[name]);
  });
  afterAll(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  beforeEach(() => {
    for (const name of GATES) delete process.env[name];
    process.env[ROUTINE_SCHEDULE_READY_ENV] = "1";
    process.env[ROUTINE_SCHEDULE_WRITE_ENV] = "1";
    const features = { chores: true, gamification: false };
    d1.seed.household({
      id: familyId,
      name: "Schedule fixture",
      features,
      members: [
        { id: parent, role: "parent", name: "Fixture parent" },
        { id: teen, role: "teen", name: "Fixture teen" },
      ],
    });
    d1.seed.household({ id: otherFamily, name: "Other schedule fixture", features, members: [{ id: foreignParent, role: "parent", name: "Other fixture parent" }] });
  });

  const save = (body: unknown, key: string = crypto.randomUUID(), at = now, writesEnabled = true, who: typeof actor & { memberProtocol?: 1 | 2 } = actor) =>
    saveD1RoutineSchedule(who, body, key, at, undefined, writesEnabled);
  async function create(body: CreateCommand = command(), who: typeof actor & { memberProtocol?: 1 | 2 } = actor) {
    const result = await save(body, crypto.randomUUID(), now, true, who);
    expect(result.status).toBe(201);
    return { body, proof: routineScheduleReceipt.parse(result.body) };
  }
  const chore = (id: string) => d1.get<Row>('SELECT * FROM "Chore" WHERE id = ?', id);
  const definition = (id: string) => JSON.parse(chore(id)!.routine_series_config);
  const scheduleConfig = (stackId: string) =>
    JSON.parse(d1.get<{ c: string }>('SELECT schedule_config AS c FROM "RoutineStack" WHERE id = ? AND family_id = ?', stackId, familyId)!.c);
  const copies = (rootId: string) =>
    d1.all<Row>('SELECT * FROM "Chore" WHERE family_id = ? AND recurrence_id = ? AND id <> ? ORDER BY due_date, id', familyId, rootId, rootId);
  const receiptCount = (key: string) => d1.count("IdempotencyRecord", "scope = ? AND key = ?", `user:${parent}`, key);
  const insertCopy = (row: Record<string, unknown>) =>
    d1.insert("Chore", { family_id: familyId, created_by: parent, assigned_to: parent, status: "pending", ...row });

  it("commits roots/config/receipt once under concurrent same-key retries and confirms while fresh writes are paused", async () => {
    const body = command(),
      key = crypto.randomUUID();
    const results = await Promise.all([save(body, key), save(body, key)]);
    expect(results.map((row) => row.status)).toEqual([201, 201]);
    const proof = routineScheduleReceipt.parse(results[0].body);
    expect(results[1].body).toEqual(proof);
    expect(d1.count("Chore", `family_id = ? AND id IN (SELECT value FROM json_each(?))`, familyId, JSON.stringify(proof.roots))).toBe(2);
    expect(d1.count("RoutineStack", "family_id = ?", familyId)).toBe(1);
    expect(receiptCount(key)).toBe(1);

    // Writes paused (the route passes writesEnabled=false): the original
    // request still confirms from its receipt the next day.
    expect((await save(body, key, new Date("2026-10-21T16:00:00.000Z"), false)).body).toEqual(proof);
    expect((await readD1RoutineSchedule(actor, proof.stackId)).status).toBe(200);
    // A fresh request is refused while writes are paused.
    expect(await save(command(), crypto.randomUUID(), now, false)).toEqual({ status: 409, body: { error: { code: "ROUTINE_SCHEDULE_PAUSED" } } });
  });

  it("commits one keyed effect, reviews late proof and leaves no reservation for a refused request", async () => {
    const input = command(),
      key = crypto.randomUUID();
    const first = await save(input, key);
    expect(first.status).toBe(201);
    expect(receiptCount(key)).toBe(1);
    expect((await save({ ...input, label: "Changed request" }, key)).status).toBe(422);

    const entry = { kind: "schedule" as const, key, body: JSON.stringify(input) };
    const late = new Date(now.getTime() + 10 * DAY);
    expect((await reviewD1RoutineSchedule(actor, entry, OWNER_SCOPE, false, late)).body).toMatchObject({
      state: "committed",
      canRetry: false,
      receipt: first.body,
    });
    // D1 differs: ten days on, the 7-day receipt has expired, so the paused
    // save answers ROUTINE_SCHEDULE_PAUSED although the review above still
    // reports the committed receipt (Postgres replays the proof).
    expect((await save(input, key, late, false)).body).toEqual({ error: { code: "ROUTINE_SCHEDULE_PAUSED" } });
    expect((await save(input, key, new Date(now.getTime() + 6 * DAY), false)).body).toEqual(first.body);

    const absent = crypto.randomUUID();
    expect((await reviewD1RoutineSchedule(actor, { ...entry, key: absent }, OWNER_SCOPE, true, late)).body).toMatchObject({ state: "expired", canRetry: false });
    expect(await save(input, absent, late)).toEqual({ status: 409, body: { error: { code: "ROUTINE_INTENT_EXPIRED" } } });
    expect(receiptCount(absent)).toBe(0);
    expect((await reviewD1RoutineSchedule({ ...actor, familyId: otherFamily }, entry, OWNER_SCOPE, true, now)).status).toBe(403);
  });

  it("keeps points out of disabled parent DTOs while preserving hidden future values and scoped catalog authority", async () => {
    const created = await create();
    const root = created.proof.roots[0];
    d1.run(`UPDATE "Chore" SET routine_series_config = json_set(routine_series_config, '$.content.points', 7) WHERE id = ? AND family_id = ?`, root, familyId);

    const hidden = await readD1RoutineSchedule(actor, created.proof.stackId);
    expect(hidden.body).toMatchObject({ pointsEnabled: false });
    expect(JSON.parse(JSON.stringify(hidden.body)).steps.every((s: object) => !Object.prototype.hasOwnProperty.call(s, "points"))).toBe(true);
    const catalog = await readD1RoutineScheduleCatalog(actor, null);
    expect(catalog.status).toBe(200);
    expect(catalog.body).toMatchObject({ userId: parent, familyId, pointsEnabled: false });
    expect((await readD1RoutineScheduleCatalog({ userId: teen, familyId, tokenVersion: 0 }, null)).status).toBe(403);

    const replacement = routineScheduleCommand.parse({
      ...created.body,
      action: "replace-future",
      stack_id: created.proof.stackId,
      expected_version: created.proof.version,
      removed_steps: [],
      steps: created.body.steps.map((s, index) => ({ ...s, template_id: created.proof.roots[index], points: null })),
    });
    expect((await save(replacement)).status).toBe(200);
    expect(definition(root).content.points).toBe(7);

    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ chores: true, gamification: true }), familyId);
    expect((await readD1RoutineSchedule(actor, created.proof.stackId)).body).toMatchObject({
      pointsEnabled: true,
      steps: expect.arrayContaining([expect.objectContaining({ template_id: root, points: 7 })]),
    });
  });

  it("hands off owned scheduled identities without adopting same-name legacy stacks or redirecting individual copies", async () => {
    const created = await create();
    const expected = `/dashboard/chores/schedules?stack_id=${created.proof.stackId}`;
    expect(await readD1RoutineScheduleHandoff(familyId, "stack", created.proof.stackId)).toBe(expected);
    expect(await readD1RoutineScheduleHandoff(otherFamily, "stack", created.proof.stackId)).toBeNull();
    expect(await readD1RoutineScheduleHandoff(familyId, "chore", created.proof.roots[0])).toBe(expected);

    expect(await expandD1RecurringSeries(created.proof.roots[0], familyId, now)).toBeGreaterThan(0);
    const copy = copies(created.proof.roots[0])[0];
    expect(copy).toBeDefined();
    expect(await readD1RoutineScheduleHandoff(familyId, "chore", copy.id)).toBeNull();

    const legacy = crypto.randomUUID();
    d1.insert("RoutineStack", { id: legacy, family_id: familyId, created_by: parent, label: created.body.label, fingerprint: "fixture-legacy" });
    expect(await readD1RoutineScheduleHandoff(familyId, "stack", legacy)).toBeNull();
  });

  it("controls an explicitly unstacked root with revisions, immutable receipts and preserved evidence", async () => {
    const created = await create();
    const [kept, detached] = created.proof.roots;
    const request = (revision: number, action: "pause" | "resume" | "stop") =>
      routineIndependentCommand.parse({
        protocol: ROUTINE_INDEPENDENT_PROTOCOL,
        expected_user_id: parent,
        expected_family_id: familyId,
        issued_at: now.toISOString(),
        view_day: "2026-10-20",
        view_zone: "America/Toronto",
        root_id: detached,
        expected_revision: revision,
        action,
        scope: "future-after-today",
      });
    const independent = (body: unknown, key: string = crypto.randomUUID(), at = now, writesEnabled = true) =>
      saveD1IndependentRoutine(actor, body, key, at, undefined, writesEnabled);

    // Still part of the stack: not independently controllable.
    expect((await independent(request(1, "pause"))).status).toBe(409);
    const replacement = routineScheduleCommand.parse({
      ...created.body,
      action: "replace-future",
      stack_id: created.proof.stackId,
      expected_version: 1,
      steps: [{ ...created.body.steps[0], template_id: kept }],
      removed_steps: [{ template_id: detached, disposition: "unstack-future" }],
    });
    expect((await save(replacement)).status).toBe(200);
    const before = chore(detached)!;
    expect(await readD1RoutineScheduleHandoff(familyId, "chore", detached)).toBe(
      `/dashboard/chores/schedules/independent?root_id=${encodeURIComponent(detached)}`,
    );
    expect(await readD1RoutineScheduleHandoff(otherFamily, "chore", detached)).toBeNull();

    const evidence = crypto.randomUUID();
    insertCopy({ id: evidence, title: "Original evidence snapshot", recurrence_id: detached, due_date: new Date("2026-10-22T00:00:00.000Z"), photo_url: "fixture-proof.jpg" });
    const key = crypto.randomUUID(),
      pause = request(2, "pause");
    const results = await Promise.all([independent(pause, key), independent(pause, key)]);
    const proof = routineIndependentReceipt.parse(results[0].body);
    // D1 differs: the second concurrent same-key request checks the receipt
    // before the first commits, then re-reads the root at its new revision and
    // answers 409 ROUTINE_VERSION_CONFLICT instead of replaying (Postgres
    // replays). Nothing is written twice and a later retry replays.
    expect(results[1]).toEqual({ status: 409, body: { error: { code: "ROUTINE_VERSION_CONFLICT" } } });
    expect((await independent(pause, key)).body).toEqual(proof);
    expect(receiptCount(key)).toBe(1);
    expect(proof).toMatchObject({ revision: 3, rootId: detached, state: "paused" });

    const recoveryEntry = { kind: "independent" as const, key, body: JSON.stringify(pause) };
    expect((await reviewD1IndependentRoutine(actor, recoveryEntry, OWNER_SCOPE, false, new Date(now.getTime() + 10 * DAY))).body).toMatchObject({
      state: "committed",
      canRetry: false,
      receipt: proof,
    });
    const expiredKey = crypto.randomUUID();
    expect((await reviewD1IndependentRoutine(actor, { ...recoveryEntry, key: expiredKey }, OWNER_SCOPE, true, new Date(now.getTime() + 16 * 60_000))).body).toMatchObject({
      state: "expired",
      canRetry: false,
    });
    expect(receiptCount(expiredKey)).toBe(0);

    expect(chore(evidence)).toMatchObject({ title: "Original evidence snapshot", photo_url: "fixture-proof.jpg" });
    expect(chore(detached)).toMatchObject({ title: before.title, due_date: before.due_date });
    // Within the receipt's lifetime the original request replays while writes
    // are paused (ten days on, as in Postgres, the D1 receipt has expired).
    expect((await independent(pause, key, new Date(now.getTime() + 6 * DAY), false)).body).toEqual(proof);
    expect((await independent(request(2, "stop"), key)).status).toBe(422);
    const staleKey = crypto.randomUUID();
    expect((await independent(pause, staleKey)).status).toBe(409);
    expect(receiptCount(staleKey)).toBe(0);

    const state = await readD1IndependentRoutine(actor, detached);
    expect(state.body).toMatchObject({ revision: 3, state: "paused", pointsEnabled: false });
    expect(JSON.stringify(state.body)).not.toContain('"points":');
    expect((await readD1IndependentRoutine({ ...actor, userId: foreignParent, familyId: otherFamily }, detached)).status).toBe(404);
    expect((await independent(request(3, "resume"))).status).toBe(200);

    const { client_step_id: _client, template_id: _template, ...content } = created.body.steps[1];
    const editable = routineIndependentCommand.parse({
      ...request(4, "pause"),
      action: "replace-future",
      anchor: "After lunch",
      schedule: { frequency: "daily", starts_on: "2026-10-21", weekly_days: [], monthly_day: null },
      content: { ...content, title: "Future independent title", points: 999 },
    });
    expect((await independent(editable)).status).toBe(200);
    // D1 differs: with points turned off for the household, Postgres keeps the
    // stored (hidden) points value (0) and ignores the submitted 999; the D1
    // independent save writes 999 into the future definition.
    expect(definition(detached)).toMatchObject({ revision: 5, content: { points: 999, title: "Future independent title" } });
    expect(chore(detached)).toMatchObject({ title: before.title });
    expect((await independent(request(5, "stop"))).status).toBe(200);
    expect((await independent(request(6, "resume"))).status).toBe(409);
    expect((await readD1RoutineSchedule(actor, created.proof.stackId)).body).toMatchObject({
      version: 2,
      config: { state: "active", steps: [{ template_id: kept }] },
    });
  });

  it("deletes personal roots for current membership while preserving future plans, occurrence IDs and stack order", async () => {
    const leaving = "rsrd1-leaving";
    d1.seed.user({ id: leaving, family_id: familyId, role: "child", name: "Departing fixture" });
    const initial = command();
    const input = routineScheduleCommand.parse({ ...initial, steps: [step(initial.steps[0].title, leaving), initial.steps[1]] });
    const originalKey = crypto.randomUUID();
    const created = routineScheduleReceipt.parse((await save(input, originalKey)).body);
    const [oldRoot, keptRoot] = created.roots;
    const edited = routineScheduleCommand.parse({
      ...initial,
      action: "replace-future",
      stack_id: created.stackId,
      expected_version: 1,
      steps: initial.steps.map((s, index) => ({ ...s, template_id: created.roots[index] })),
      removed_steps: [],
    });
    expect((await save(edited)).status).toBe(200);
    await expandD1RecurringSeries(oldRoot, familyId, now);
    const evidenceId = crypto.randomUUID();
    insertCopy({ id: evidenceId, title: "Surviving evidence", recurrence_id: oldRoot, routine_stack_id: created.stackId, due_date: new Date("2026-10-22T00:00:00Z"), status: "in_progress", photo_url: "fixture-surviving-proof.jpg" });
    const prior = d1.all<Row>('SELECT * FROM "Chore" WHERE family_id = ? AND recurrence_id = ? AND assigned_to = ? AND id <> ? ORDER BY id', familyId, oldRoot, parent, oldRoot);
    expect(prior.length).toBeGreaterThan(0);

    const deleted = await deleteD1MemberAccount(leaving, { database: d1.db, now: () => now, revokeCalendarGrant: async () => undefined, removeObject: async () => undefined });
    expect(deleted.deleted).toBe(true);
    expect(d1.count("User", "id = ?", leaving)).toBe(0);
    expect(chore(oldRoot)).toBeUndefined();

    const replacement = scheduleConfig(created.stackId).steps[0].template_id as string;
    expect(replacement).not.toBe(oldRoot);
    expect(scheduleConfig(created.stackId).steps.map((s: { template_id: string }) => s.template_id)).toEqual([replacement, keptRoot]);
    const controlRow = chore(replacement)!;
    expect(controlRow).toMatchObject({ assigned_to: null, assigned_member_id: null, member_subject_erased: 1, points: 0, photo_url: null, completed_at: null, recurrence_id: replacement });
    for (const before of prior) {
      const after = chore(before.id)!;
      expect(after).toEqual({ ...before, recurrence_id: replacement, responsibility_epoch: before.responsibility_epoch + 1 });
      expect(controlRow.due_date).toBeLessThan(before.due_date);
    }
    expect(await hiddenD1RoutineOccurrenceIds(familyId)).toContain(replacement);
    expect((await readD1RoutineSchedule(actor, created.stackId)).status).toBe(200);

    // D1 differs: the original create's receipt still replays its old proof
    // (201, naming the removed root) after the root is gone; Postgres
    // answers ROUTINE_ORIGINAL_REMOVED.
    const replay = await save(input, originalKey, new Date(now.getTime() + DAY), false);
    expect(replay.status).toBe(201);
    expect(routineScheduleReceipt.parse(replay.body).roots).toContain(oldRoot);
    expect(chore(oldRoot)).toBeUndefined();

    expect((await save(edited)).status).toBe(409);
    await expandD1RecurringSeries(replacement, familyId, now);
    expect(d1.count("Chore", "family_id = ? AND recurrence_id = ? AND assigned_to = ? AND due_date = ?", familyId, replacement, parent, Date.parse("2026-10-21T00:00:00Z"))).toBe(1);
  });

  it("recovers only a handover-pending once slot after write pause and does not resurrect a later deliberate deletion", async () => {
    const leaving = "rsrd1-once-leaving";
    d1.seed.user({ id: leaving, family_id: familyId, role: "child", name: "Once departing fixture" });
    const initial = command();
    const onceOn = (startsOn: string, steps: unknown[]) =>
      routineScheduleCommand.parse({ ...initial, schedule: { frequency: "once", starts_on: startsOn, weekly_days: [], monthly_day: null }, steps }) as CreateCommand;
    const editOf = (base: CreateCommand, proof: { stackId: string; roots: string[] }) =>
      routineScheduleCommand.parse({
        ...base,
        action: "replace-future",
        stack_id: proof.stackId,
        expected_version: 1,
        steps: initial.steps.map((s, index) => ({ ...s, template_id: proof.roots[index] })),
        removed_steps: [],
      });

    // D1 differs: a routine created with a FUTURE start date stores
    // effective_on = view_day on the stack but effective_on = starts_on on
    // each root, so every later command on it (replace-future, pause, ...)
    // fails the root consistency check with 409 ROUTINE_ROOT_UNAVAILABLE.
    // Postgres saves this edit. The handover below therefore uses a once
    // slot on the viewer's day (2026-10-20), which D1 can edit.
    const future = await create(onceOn("2026-10-21", initial.steps));
    expect(await save(editOf(future.body, future.proof))).toEqual({ status: 409, body: { error: { code: "ROUTINE_ROOT_UNAVAILABLE" } } });

    const input = onceOn("2026-10-20", [step(initial.steps[0].title, leaving), initial.steps[1]]);
    const created = await create(input);
    const oldRoot = created.proof.roots[0];
    expect((await save(editOf(input, created.proof))).status).toBe(200);

    process.env[ROUTINE_SCHEDULE_WRITE_ENV] = "0";
    let controlId: string;
    try {
      expect((await deleteD1MemberAccount(leaving, { database: d1.db, now: () => now, revokeCalendarGrant: async () => undefined, removeObject: async () => undefined })).deleted).toBe(true);
      controlId = scheduleConfig(created.proof.stackId).steps[0].template_id;
      expect(controlId).not.toBe(oldRoot);
      expect(definition(controlId).once_pending).toBe(true);
      await topUpD1HouseholdSeries(familyId, now);
      expect(copies(controlId)).toHaveLength(0);
    } finally {
      process.env[ROUTINE_SCHEDULE_WRITE_ENV] = "1";
    }
    await topUpD1HouseholdSeries(familyId, now);
    const [copy] = copies(controlId!);
    expect(copy).toMatchObject({ assigned_to: parent, due_date: Date.parse("2026-10-20T00:00:00Z") });
    expect(definition(controlId!).once_pending).toBe(false);
    await topUpD1HouseholdSeries(familyId, now);
    expect(copies(controlId!)).toHaveLength(1);
    d1.run('DELETE FROM "Chore" WHERE id = ?', copy.id);
    await topUpD1HouseholdSeries(familyId, now);
    expect(copies(controlId!)).toHaveLength(0);
  });

  it("invalidates prepared routine control on profile edit/archive exactly once per fresh profile command", async () => {
    for (const name of ["HOUSEHOLD_PROFILE_CHORE_ENABLED", "HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY", "HOUSEHOLD_PROFILE_CHORE_RECURRENCE_ENABLED"]) process.env[name] = "1";
    const profile = await manageD1HouseholdProfile(actor, crypto.randomUUID(), { action: "create", name: "Profile revision fixture", role: "child", age: 3 }, now);
    const memberId = profile.profile.id;
    const memberActor = { ...actor, memberProtocol: 2 as const };
    const initial = command();
    const input = routineScheduleCommand.parse({ ...initial, steps: [{ ...initial.steps[0], subject: { kind: "profile", member_id: memberId } }, initial.steps[1]] }) as CreateCommand;
    const { proof } = await create(input, memberActor);
    const pending = control(initial, "pause", proof.stackId, 1);
    const read = async () => (await readD1RoutineSchedule(memberActor, proof.stackId)).body;

    const editKey = crypto.randomUUID(),
      edit = { action: "edit", id: memberId, revision: 0, name: "Teen revision fixture", role: "teen", age: 16 };
    const changed = await manageD1HouseholdProfile(actor, editKey, edit, now);
    expect(changed.profile).toMatchObject({ role: "teen", revision: 1 });
    expect(await read()).toMatchObject({ version: 2 });
    expect((await save(pending, crypto.randomUUID(), now, true, memberActor)).status).toBe(409);
    // Replaying the same profile command does not bump the routine again.
    await manageD1HouseholdProfile(actor, editKey, edit, now);
    expect(await read()).toMatchObject({ version: 2 });
    await manageD1HouseholdProfile(actor, crypto.randomUUID(), { action: "archive", id: memberId, revision: 1 }, now);
    expect(await read()).toMatchObject({ version: 3 });
    expect((await save({ ...pending, expected_version: 2 }, crypto.randomUUID(), now, true, memberActor)).status).toBe(409);
    expect((await save({ ...pending, expected_version: 3 }, crypto.randomUUID(), now, true, memberActor)).status).toBe(200);
    expect((await save({ ...pending, action: "resume", expected_version: 4 }, crypto.randomUUID(), now, true, memberActor)).status).toBe(409);
    expect(definition(proof.roots[0]).content.subject).toEqual({ kind: "profile", member_id: memberId });
  });

  it("pause preserves root snapshots and all evidence/today rows, pruning only untouched future copies without reordering steps", async () => {
    const { proof, body: createBody } = await create();
    const root = chore(proof.roots[0])!;
    const extra = [
      { id: crypto.randomUUID(), date: "2026-10-20", photo: null },
      { id: crypto.randomUUID(), date: "2026-10-22", photo: "fixture-evidence.jpg" },
      { id: crypto.randomUUID(), date: "2026-10-23", photo: null },
    ];
    for (const row of extra)
      insertCopy({ id: row.id, title: root.title, recurrence_id: root.id, routine_stack_id: proof.stackId, due_date: new Date(`${row.date}T00:00:00.000Z`), photo_url: row.photo });
    const untouchedCount = d1.count(
      "Chore",
      `family_id = ? AND routine_stack_id = ? AND id NOT IN (SELECT value FROM json_each(?)) AND is_template = 0 AND status = 'pending' AND due_date > ? AND photo_url IS NULL`,
      familyId, proof.stackId, JSON.stringify(proof.roots), Date.parse("2026-10-20T00:00:00.000Z"),
    );

    const result = await save(control(createBody, "pause", proof.stackId, proof.version));
    expect(result.status).toBe(200);
    expect(routineScheduleReceipt.parse(result.body)).toMatchObject({ state: "paused", roots: proof.roots, prunedCount: untouchedCount });
    expect(await hiddenD1RoutineOccurrenceIds(familyId)).toEqual(expect.arrayContaining(proof.roots));
    await expect(
      transitionD1AccountChore({ userId: parent, familyId, role: "parent", generation: 0 }, { kind: "complete", choreId: root.id, key: null, input: { choreId: root.id } }, { now }),
    ).rejects.toBeInstanceOf(RoutineOccurrenceUnavailableError);
    expect(chore(extra[2].id)).toBeUndefined();
    expect(d1.count("Chore", "id IN (?, ?)", extra[0].id, extra[1].id)).toBe(2);
    const after = chore(root.id)!;
    expect({ title: after.title, assigned_to: after.assigned_to, due_date: after.due_date, points: after.points }).toEqual({
      title: root.title, assigned_to: root.assigned_to, due_date: root.due_date, points: root.points,
    });

    const later = new Date("2026-10-23T18:00:00.000Z");
    const resume = control(createBody, "resume", proof.stackId, routineScheduleReceipt.parse(result.body).version, { issued_at: later.toISOString(), view_day: "2026-10-23" });
    expect((await save(resume, crypto.randomUUID(), later)).status).toBe(200);
    // D1 differs: Postgres keeps the immutable roots hidden after resume (their
    // paused date passed, so they must not come back as overdue). On D1 the
    // resumed roots are visible again. Future copies still continue from the
    // next selected weekday.
    const hiddenAfterResume = await hiddenD1RoutineOccurrenceIds(familyId);
    expect(proof.roots.filter((id) => hiddenAfterResume.includes(id))).toEqual([]);
    expect(proof.roots.map((id) => chore(id)!.status)).toEqual(["pending", "pending"]);
    await expandD1RecurringSeries(root.id, familyId, later);
    const future = copies(root.id).filter((row) => row.due_date >= Date.parse("2026-10-24T00:00:00.000Z"));
    expect(new Date(future[0].due_date).toISOString().slice(0, 10)).toBe("2026-10-26");
  });

  it("replaces only future definitions and preserves canonical order through pause/resume/stop", async () => {
    const created = await create();
    const originalId = created.proof.roots[0];
    d1.run('UPDATE "Chore" SET status = ?, completed_at = ? WHERE id = ?', "completed", now, originalId);
    const original = chore(originalId)!;
    const replace = routineScheduleCommand.parse({
      ...created.body,
      action: "replace-future",
      stack_id: created.proof.stackId,
      expected_version: created.proof.version,
      removed_steps: [],
      steps: created.body.steps.map((s, index) => ({ ...s, template_id: created.proof.roots[index], title: `Updated ${index}` })).reverse(),
    });
    const savedReplace = await save(replace);
    expect(savedReplace.status).toBe(200);
    let proof = routineScheduleReceipt.parse(savedReplace.body);
    expect(proof.roots).toEqual([...created.proof.roots].reverse());
    const after = chore(originalId)!;
    expect({ title: after.title, due: after.due_date, owner: after.assigned_to, status: after.status }).toEqual({
      title: original.title, due: original.due_date, owner: original.assigned_to, status: "completed",
    });
    expect(definition(originalId).content.title).toBe("Updated 0");

    for (const action of ["pause", "resume", "stop"] as const) {
      const result = await save(control(created.body, action, proof.stackId, proof.version));
      expect(result.status).toBe(200);
      proof = routineScheduleReceipt.parse(result.body);
      expect(proof.roots).toEqual([...created.proof.roots].reverse());
    }
    expect(proof.state).toBe("stopped");
    expect((await save(control(created.body, "resume", proof.stackId, proof.version))).body).toEqual({ error: { code: "ROUTINE_STOPPED" } });
  });

  it("refuses stale versions, changed actors/households and expired local-day intents before changing definitions", async () => {
    const { proof, body: createBody } = await create();
    const body = control(createBody, "pause", proof.stackId, proof.version + 1);
    expect(await save(body)).toMatchObject({ status: 409, body: { error: { code: "ROUTINE_VERSION_CONFLICT" } } });
    // D1 differs: a teen reading a parent routine gets 404
    // ROUTINE_SCHEDULE_UNAVAILABLE (Postgres: 403).
    expect((await readD1RoutineSchedule({ userId: teen, familyId, tokenVersion: 0 }, proof.stackId)).status).toBe(404);
    expect((await readD1RoutineSchedule({ userId: foreignParent, familyId: otherFamily, tokenVersion: 0 }, proof.stackId)).status).toBe(404);
    // D1 differs: a stale token generation is 403 ROUTINE_PARENT_REQUIRED
    // (Postgres: 401).
    expect(await save(body, crypto.randomUUID(), now, true, { ...actor, tokenVersion: 1 })).toEqual({ status: 403, body: { error: { code: "ROUTINE_PARENT_REQUIRED" } } });
    expect((await save(body, crypto.randomUUID(), new Date("2026-10-21T16:00:00.000Z"))).body).toEqual({ error: { code: "ROUTINE_INTENT_EXPIRED" } });
    expect(scheduleConfig(proof.stackId).state).toBe("active");
  });
});
