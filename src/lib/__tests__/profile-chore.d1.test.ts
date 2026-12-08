/**
 * Email-free profile chores on D1 (ported from the PostgreSQL
 * profile-chore.integration.test.ts, retire-postgres step 3).
 *
 * The D1 code paths the app uses in production:
 *   - create: POST /api/chores/create -> handleD1ChoreCreation -> createD1Chore
 *     (cases that pin dates call createD1Chore with `now`, as the route does
 *     with the real clock);
 *   - top-up: expandD1RecurringSeries (the series window the Worker fills);
 *   - device complete/Undo: POST /api/device/chores/:id/complete ->
 *     runD1DeviceChore -> runD1ProfileChore (pinned cases call
 *     runD1DeviceChore with `now`);
 *   - parent verify/reject: POST /api/chores/verify -> checkD1Chore.
 *
 * Unlike the Postgres library functions, every D1 profile path re-checks the
 * HOUSEHOLD_PROFILE_CHORE_* rollout gates itself, so this suite turns the
 * profile gate on for each test and the recurrence gate where a case needs it.
 *
 * D1 commits each effect and its completed receipt in one batch, so the
 * Postgres "outer response store lost after the transaction" state cannot
 * arise; those cases become "the batch committed chore + completed receipt
 * together, and a retry whose first response was lost replays it exactly".
 *
 * Not ported:
 *   - "keeps same-name catalog objects semantically attached to their profile
 *     tables": inspects pg_constraint/pg_index definitions (Postgres catalog
 *     only). The D1 equivalent asserted here is that the subject triggers and
 *     Chore_family_member_due_idx belong to "Chore" in sqlite_master.
 *   - The Postgres SQLSTATE 23514 codes: D1 raises the migration's named
 *     trigger messages instead; those messages are asserted.
 *   - `lockHousehold` + `profileSubjectForVerify` + `rejectProfileChoreInTx`
 *     as separate Prisma-transaction helpers: Postgres-only library code. The
 *     same behaviour is asserted through the verify route's checkD1Chore.
 *   - The two concurrent top-ups "serialize" on a Postgres row lock; on D1 they
 *     race and the read witness + ON CONFLICT(recurrence_id,due_date) make the
 *     loser add nothing (asserted).
 */
import { json, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { createD1Chore, readD1CreatedChore } from "@/lib/cloudflare/chore-create";
import { expandD1RecurringSeries } from "@/lib/cloudflare/recurring-chores";
import { runD1DeviceChore } from "@/lib/cloudflare/device-writes";
import { prepareD1DeviceSession } from "@/lib/cloudflare/device-sessions";
import { withD1ReadClient, type NativeD1 } from "@/lib/cloudflare/read-client";
import { profileChoreCreateSchema } from "@/lib/profile-chore-create-contract";
import { profileChoreActionAvailability, readChoreSubject } from "@/lib/chore-profile";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import type { DeviceActor } from "@/lib/device-session";
import { POST as CREATE } from "@/app/api/chores/create/route";
import { POST as VERIFY } from "@/app/api/chores/verify/route";
import { POST as DEVICE_COMPLETE } from "@/app/api/device/chores/[id]/complete/route";

jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);

const FAMILY_A = "pcd1-family-a";
const FAMILY_B = "pcd1-family-b";
const PARENT_A = "pcd1-parent-a";
const PARENT_B = "pcd1-parent-b";
const CHILD_A = "pcd1-child-a";
const TEEN_A = "pcd1-teen-a";
const BAD_TEEN_A = "pcd1-bad-teen";
const CHILD_B = "pcd1-child-b";
const DEVICE_A = "pcd1-device-a";

const DATE = new Date("2026-10-11T00:00:00.000Z");
const NOON = new Date("2026-10-11T12:00:00.000Z");
const GATES = [
  "HOUSEHOLD_PROFILE_CHORE_ENABLED",
  "HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY",
  "HOUSEHOLD_PROFILE_CHORE_RECURRENCE_ENABLED",
  "SHARED_DEVICE_ENABLED",
] as const;

type ChoreRow = {
  id: string;
  status: string;
  assigned_to: string | null;
  assigned_member_id: string | null;
  member_subject_erased: number;
  due_date: number;
  is_template: number;
  recurrence_id: string | null;
  verified_notes: string | null;
};

function profileInput(memberId: string, title: string, dueDate = "2026-10-11") {
  return profileChoreCreateSchema.parse({
    protocol: 2,
    selection: { memberId },
    title,
    description: "A profile-only chore integration fixture",
    points: 10,
    due_date: dueDate,
    difficulty: "easy",
    frequency: "once",
    photo_url: null,
  });
}

function recurringProfileInput(memberId: string, title: string) {
  return profileChoreCreateSchema.parse({
    protocol: 2,
    selection: { memberId },
    title,
    description: "A recurring profile routine integration fixture",
    points: 10,
    due_date: "2026-10-12",
    difficulty: "easy",
    frequency: "weekly",
    weekly_days: [1, 4],
    photo_url: null,
    routine: "Morning reset",
    routine_order: 1,
  });
}

describe("profile-only chores on D1", () => {
  const d1 = useD1();
  const saved = new Map<string, string | undefined>();
  let seq = 0;
  const key = (label = "k") => `pcd1-${label}-${String(++seq).padStart(4, "0")}-abcdef`;
  const actorA = { userId: PARENT_A, familyId: FAMILY_A, generation: 0 };

  beforeAll(() => {
    for (const name of GATES) saved.set(name, process.env[name]);
  });
  afterAll(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const recurrence = (on: boolean) => {
    if (on) process.env.HOUSEHOLD_PROFILE_CHORE_RECURRENCE_ENABLED = "1";
    else delete process.env.HOUSEHOLD_PROFILE_CHORE_RECURRENCE_ENABLED;
  };

  beforeEach(() => {
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "1";
    process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY = "1";
    process.env.SHARED_DEVICE_ENABLED = "true";
    recurrence(false);
    d1.seed.household({ id: FAMILY_A, device_writes_enabled: true, members: [{ id: PARENT_A, role: "parent", name: "Fixture parent A" }] });
    d1.seed.household({ id: FAMILY_B, members: [{ id: PARENT_B, role: "parent", name: "Fixture parent B" }] });
    d1.insert("HouseholdMember", [
      { id: CHILD_A, family_id: FAMILY_A, name: "Fixture child A", role: "child", age: 8 },
      { id: TEEN_A, family_id: FAMILY_A, name: "Fixture teen A", role: "teen", age: 15 },
      { id: BAD_TEEN_A, family_id: FAMILY_A, name: "Fixture invalid teen", role: "teen", age: 10 },
      { id: CHILD_B, family_id: FAMILY_B, name: "Fixture child B", role: "child", age: 8 },
    ]);
    d1.insert("HouseholdDevice", { id: DEVICE_A, family_id: FAMILY_A, label: "Profile chore tablet", platform: "web", created_by: PARENT_A });
  });

  /** A live device session at `now` (the access token expires shortly after). */
  async function deviceAt(now: Date): Promise<{ actor: DeviceActor; access: string }> {
    const session = prepareD1DeviceSession(d1.db, DEVICE_A, FAMILY_A, now);
    await d1.db.batch(session.statements);
    return {
      actor: { kind: "device", deviceId: DEVICE_A, familyId: FAMILY_A, sessionId: session.tokens.sessionId, label: "Profile chore tablet" },
      access: session.tokens.accessToken,
    };
  }
  async function deviceRun(kind: "complete" | "undo", choreId: string, now: Date, memberId = CHILD_A) {
    const { actor } = await deviceAt(now);
    return runD1DeviceChore(actor, { kind, choreId, memberId, profile: true }, key("device"), { now });
  }

  async function create(input: ReturnType<typeof profileInput>, now = NOON, k: string = key("create")) {
    return createD1Chore(actorA, { kind: "profile", input }, k, { now });
  }
  async function createChore(memberId: string, title: string) {
    const result = await create(profileInput(memberId, title));
    expect(result.status).toBe(200);
    return (result.body as { chore: { id: string } }).chore;
  }

  const createRoute = (body: unknown, k: string | null, as = PARENT_A) =>
    CREATE(routeRequest("/api/chores/create", { as, body, headers: k ? { "Idempotency-Key": k } : {} }));
  const verify = (body: unknown, as = PARENT_A) => VERIFY(routeRequest("/api/chores/verify", { as, body }));

  const chore = (id: string) => d1.get<ChoreRow>('SELECT * FROM "Chore" WHERE id = ?', id)!;
  const series = (rootId: string) =>
    d1.all<ChoreRow>('SELECT * FROM "Chore" WHERE recurrence_id = ? ORDER BY due_date', rootId);
  const days = (rootId: string) => series(rootId).map((row) => new Date(row.due_date).toISOString().slice(0, 10));
  const insertDirect = (id: string, familyId: string, memberId: string) =>
    d1.run(
      'INSERT INTO "Chore" (id, family_id, title, assigned_to, assigned_member_id, due_date, created_by) VALUES (?, ?, ?, NULL, ?, ?, ?)',
      id, familyId, `Direct ${id}`, memberId, DATE, PARENT_A,
    );
  const sqlFailure = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as { message?: string }).message ?? String(error);
    }
    return null;
  };

  it("keeps profile subjects nullable while the occurrence ledger remains account-required", () => {
    const column = (table: string) =>
      d1.all<{ name: string; notnull: number }>(`PRAGMA table_info("${table}")`).find((c) => c.name === "assigned_to");
    expect(column("Chore")).toMatchObject({ notnull: 0 });
    expect(column("ChoreAssignment")).toMatchObject({ notnull: 1 });

    insertDirect("pcd1-direct-nullable", FAMILY_A, CHILD_A);
    expect(d1.count("Chore", "id = ? AND assigned_to IS NULL", "pcd1-direct-nullable")).toBe(1);
    expect(
      sqlFailure(() =>
        d1.run(
          'INSERT INTO "ChoreAssignment" (id, family_id, chore_id, assigned_to, assigned_member_id, due_date) VALUES (?, ?, ?, NULL, ?, ?)',
          "pcd1-assignment-null", FAMILY_A, "pcd1-direct-nullable", CHILD_A, DATE,
        ),
      ),
    ).toMatch(/NOT NULL constraint failed: ChoreAssignment\.assigned_to/);
  });

  it("fails closed for role-age, archived, mapped, and cross-household subjects", async () => {
    const refused = /Profile chore subject must be active and unlinked/;
    expect(sqlFailure(() => insertDirect("pcd1-bad-age", FAMILY_A, BAD_TEEN_A))).toMatch(refused);
    expect(sqlFailure(() => insertDirect("pcd1-foreign", FAMILY_A, CHILD_B))).toMatch(refused);

    // The create route refuses the same subjects before writing anything.
    const post = (memberId: string, title: string) =>
      createRoute({ protocol: 2, selection: { memberId }, title, due_date: "2026-10-11", difficulty: "easy", frequency: "once", photo_url: null }, key());
    const badAge = await json(await post(BAD_TEEN_A, "Invalid teen age"));
    expect(badAge).toEqual({ status: 409, body: { error: "PROFILE_TARGET_CONFLICT" } });
    const foreign = await json(await post(CHILD_B, "Foreign profile"));
    expect(foreign).toEqual({ status: 404, body: { error: "PROFILE_TARGET_UNAVAILABLE" } });

    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', NOON, CHILD_A);
    expect(sqlFailure(() => insertDirect("pcd1-archived", FAMILY_A, CHILD_A))).toMatch(refused);
    expect((await post(CHILD_A, "Archived profile")).status).toBe(409);

    d1.run('UPDATE "HouseholdMember" SET archived_at = NULL WHERE id = ?', CHILD_A);
    d1.insert("HouseholdMemberLegacyMapping", { user_id: PARENT_A, member_id: CHILD_A, family_id: FAMILY_A });
    expect(sqlFailure(() => insertDirect("pcd1-mapped", FAMILY_A, CHILD_A))).toMatch(refused);
    expect((await post(CHILD_A, "Mapped profile")).status).toBe(409);

    expect(d1.count("Chore", "family_id = ?", FAMILY_A)).toBe(0);
    expect(d1.count("IdempotencyRecord", "family_id = ?", FAMILY_A)).toBe(0);
  });

  it("replays one profile creation and never creates an account or notification", async () => {
    const body = { protocol: 2, selection: { memberId: CHILD_A }, title: "Idempotent profile chore", description: "A profile-only chore integration fixture", points: 10, due_date: "2026-10-11", difficulty: "easy", frequency: "once", photo_url: null };
    const k = key("idem");
    const before = [d1.count("User", "family_id = ?", FAMILY_A), d1.count("Notification", "user_id = ?", PARENT_A)];

    const first = await json(await createRoute(body, k));
    expect(first.status).toBe(200);
    const replay = await createRoute(body, k);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body).toEqual(first.body);
    expect(first.body.chore).toMatchObject({ title: "Idempotent profile chore", subject: { kind: "profile", memberId: CHILD_A } });

    expect(d1.count("Chore", "family_id = ? AND assigned_member_id = ?", FAMILY_A, CHILD_A)).toBe(1);
    expect(d1.count("IdempotencyRecord", "family_id = ?", FAMILY_A)).toBe(1);
    expect([d1.count("User", "family_id = ?", FAMILY_A), d1.count("Notification", "user_id = ?", PARENT_A)]).toEqual(before);

    const changed = await json(await createRoute({ ...body, title: "Different payload" }, k));
    expect(changed.status).toBe(422);
    expect(d1.count("Chore", "family_id = ?", FAMILY_A)).toBe(1);

    // HTTP response hydration uses current canonical fields, not cached prose.
    d1.run('UPDATE "Chore" SET title = ? WHERE id = ?', "Synthetic updated title", first.body.choreId);
    const current = await readD1CreatedChore(actorA, { choreId: first.body.choreId, choreGeneration: first.body.choreGeneration }, CHILD_A);
    expect(current).toMatchObject({ status: 200, body: { chore: { title: "Synthetic updated title", subject: { kind: "profile", memberId: CHILD_A } } } });
    const wrongBirth = await readD1CreatedChore(actorA, { choreId: first.body.choreId, choreGeneration: "00000000-0000-4000-8000-000000000000" }, CHILD_A);
    expect(wrongBirth.status).toBe(409);
  });

  it("creates bounded selected-weekday profile occurrences and stops safely on lifecycle change", async () => {
    recurrence(true);
    const result = await create(recurringProfileInput(CHILD_A, "Recurring profile routine"), new Date("2026-10-12T12:00:00.000Z"));
    expect(result.status).toBe(200);
    const template = (result.body as { chore: Record<string, unknown> & { id: string } }).chore;
    expect(template).toMatchObject({
      frequency: "weekly",
      weekly_days: [1, 4],
      recurrence_id: template.id,
      is_template: true,
      subject: { kind: "profile", memberId: CHILD_A },
    });

    expect(days(template.id)).toEqual([
      "2026-10-12", "2026-10-15", "2026-10-19", "2026-10-22",
      "2026-10-26", "2026-10-29", "2026-11-02", "2026-11-05",
    ]);
    const rows = series(template.id);
    expect(rows.every((row) => row.assigned_to === null && row.assigned_member_id === CHILD_A)).toBe(true);
    expect(rows.filter((row) => row.is_template === 1)).toHaveLength(1);
    expect(d1.count("ChoreAssignment", "family_id = ?", FAMILY_A)).toBe(0);

    const done = await deviceRun("complete", template.id, new Date("2026-10-12T12:00:00.000Z"));
    expect(done).toMatchObject({ status: 200, body: { chore: { id: template.id, status: "completed" }, alreadyCompleted: false } });
    expect(series(template.id)).toHaveLength(8);

    d1.run('DELETE FROM "Chore" WHERE recurrence_id = ? AND id <> ? AND status = ? AND due_date = ?', template.id, template.id, "pending", new Date("2026-11-05T00:00:00.000Z"));
    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', NOON, CHILD_A);
    expect(await expandD1RecurringSeries(template.id, FAMILY_A, new Date("2026-10-12T12:00:00.000Z"))).toBe(0);
    expect(series(template.id)).toHaveLength(7);
  });

  it("retains the recurring profile subject and history when the read capability is rolled back", async () => {
    recurrence(true);
    const created = await create(recurringProfileInput(CHILD_A, "Paused profile routine"), new Date("2026-10-12T12:00:00.000Z"));
    const templateId = (created.body as { chore: { id: string } }).chore.id;
    recurrence(false);

    const { stored, member } = await withD1ReadClient(
      async (db) => ({
        stored: await db.chore.findUnique({
          where: { id: templateId },
          select: { id: true, assigned_to: true, assigned_member_id: true, member_subject_erased: true, frequency: true, recurrence_id: true, status: true, title: true },
        }),
        member: await db.householdMember.findUnique({
          where: { id: CHILD_A },
          select: {
            id: true, family_id: true, name: true, role: true, age: true, archived_at: true, erasure_user_id: true,
            legacy_mapping: { select: { user_id: true } }, account_link: { select: { user_id: true } },
          },
        }),
      }),
      d1.db as unknown as NativeD1,
    );
    expect(stored).toMatchObject({
      assigned_to: null,
      assigned_member_id: CHILD_A,
      frequency: "weekly",
      recurrence_id: templateId,
      status: "pending",
      title: "Paused profile routine",
    });
    expect(readChoreSubject({ ...stored!, assignee: null, assigneeMember: member }, FAMILY_A)).toEqual({
      kind: "profile",
      memberId: CHILD_A,
      name: "Fixture child A",
      role: "child",
    });
    expect(profileChoreActionAvailability(stored!)?.state).toBe("paused");

    // The device refuses the paused occurrence and leaves its history alone.
    const refused = await deviceRun("complete", templateId, new Date("2026-10-12T12:00:00.000Z"));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: "MEMBER_PROTOCOL_UNAVAILABLE" } });
    expect(chore(templateId).status).toBe("pending");
    expect(series(templateId)).toHaveLength(8);
  });

  it("refuses recurring creation before a completed receipt can replay", async () => {
    const body = {
      protocol: 2, selection: { memberId: CHILD_A }, title: "Held recurring profile draft",
      description: "A recurring profile routine integration fixture", points: 10, due_date: "2026-10-12",
      difficulty: "easy", frequency: "weekly", weekly_days: [1, 4], photo_url: null, routine: "Morning reset", routine_order: 1,
    };
    const k = key("gate");
    const receiptBody = { chore: { id: "never-replay-this" } };
    d1.insert("IdempotencyRecord", {
      id: "pcd1-receipt-gate",
      scope: `user:${PARENT_A}`,
      key: k,
      family_id: FAMILY_A,
      user_id: PARENT_A,
      action: "chore.profile.create",
      request_hash: hashIdempotentRequest("chore.profile.create", profileChoreCreateSchema.parse(body)),
      response_status: 200,
      response_body: receiptBody,
      created_at: new Date(),
      expires_at: new Date(Date.now() + 60_000),
    });

    const refused = await json(await createRoute(body, k));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: "MEMBER_PROTOCOL_UNAVAILABLE" });
    expect(refused.body).not.toMatchObject({ chore: expect.anything() });
    expect(d1.count("Chore", "family_id = ? AND assigned_member_id = ?", FAMILY_A, CHILD_A)).toBe(0);
    const receipt = d1.get<{ response_status: number; response_body: string }>('SELECT response_status, response_body FROM "IdempotencyRecord" WHERE key = ?', k)!;
    expect({ status: receipt.response_status, body: JSON.parse(receipt.response_body) }).toEqual({ status: 200, body: receiptBody });
  });

  it("retains a pending repeated occurrence when the recurrence gate rolls back", async () => {
    recurrence(true);
    const created = await create(recurringProfileInput(CHILD_A, "Rollback repeated profile"), new Date("2026-10-12T12:00:00.000Z"));
    const templateId = (created.body as { chore: { id: string } }).chore.id;
    recurrence(false);
    const occurrence = series(templateId).find((row) => row.id !== templateId)!;

    const outcome = await deviceRun("complete", occurrence.id, new Date(occurrence.due_date));
    expect(outcome.status).toBe(409);
    expect(outcome.body).toMatchObject({ error: { code: "MEMBER_PROTOCOL_UNAVAILABLE" } });
    expect(chore(occurrence.id)).toMatchObject({ status: "pending", assigned_to: null });
    expect(d1.count("DeviceAuditEvent", "family_id = ? AND subject_member_id = ?", FAMILY_A, CHILD_A)).toBe(0);
    expect(d1.count("IdempotencyRecord", "scope = ?", `device:${DEVICE_A}`)).toBe(0);
  });

  it("races concurrent top-ups to one insert and keeps one monthly Jan-31 anchor", async () => {
    recurrence(true);
    const monthly = profileChoreCreateSchema.parse({
      protocol: 2, selection: { memberId: CHILD_A }, title: "Monthly profile anchor",
      due_date: "2027-01-31", difficulty: "easy", frequency: "monthly", photo_url: null,
    });
    const created = await create(monthly, new Date("2027-01-31T12:00:00.000Z"));
    const templateId = (created.body as { chore: { id: string } }).chore.id;
    expect(days(templateId)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);

    const results = await Promise.all(
      [0, 1].map(() => expandD1RecurringSeries(templateId, FAMILY_A, new Date("2027-02-28T12:00:00.000Z"))),
    );
    expect(results.filter((count) => count > 0)).toHaveLength(1);
    expect(results.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(days(templateId)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);

    await expandD1RecurringSeries(templateId, FAMILY_A, new Date("2027-03-31T12:00:00.000Z"));
    expect(days(templateId)).toContain("2027-05-31");
  });

  it("commits the chore and its completed receipt together and replays after a lost response", async () => {
    const body = { protocol: 2, selection: { memberId: CHILD_A }, title: "Lost response profile chore", due_date: "2026-10-11", difficulty: "easy", frequency: "once", photo_url: null };
    const k = key("lost");
    // The client never sees this first response.
    const first = await json(await createRoute(body, k));
    expect(first.status).toBe(200);
    expect(d1.count("Chore", "family_id = ? AND assigned_member_id = ?", FAMILY_A, CHILD_A)).toBe(1);
    const receipt = d1.get<{ response_status: number; response_body: string }>('SELECT response_status, response_body FROM "IdempotencyRecord" WHERE family_id = ? AND key = ?', FAMILY_A, k)!;
    expect(receipt.response_status).toBe(200);
    expect(JSON.parse(receipt.response_body)).toMatchObject({ choreId: first.body.choreId, choreGeneration: first.body.choreGeneration });

    const retry = await createRoute(body, k);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(retry)).body).toEqual(first.body);
    expect(d1.count("Chore", "family_id = ? AND assigned_member_id = ?", FAMILY_A, CHILD_A)).toBe(1);
  });

  it("replays a recurring profile series after a lost response", async () => {
    recurrence(true);
    const input = recurringProfileInput(CHILD_A, "Lost recurring response");
    const k = key("lostrec");
    const now = new Date("2026-10-12T12:00:00.000Z");
    const first = await create(input, now, k);
    expect(first.status).toBe(200);
    const firstBody = first.body as { chore: { recurrence_id: string } };
    const receipt = d1.get<{ response_status: number; response_body: string }>('SELECT response_status, response_body FROM "IdempotencyRecord" WHERE family_id = ? AND key = ?', FAMILY_A, k)!;
    expect(receipt.response_status).toBe(200);
    expect(JSON.parse(receipt.response_body)).toEqual(JSON.parse(JSON.stringify(firstBody)));
    expect(series(firstBody.chore.recurrence_id)).toHaveLength(8);

    const retry = await create(input, now, k);
    expect(retry).toMatchObject({ status: 200, replayed: true });
    expect(retry.body).toEqual(JSON.parse(JSON.stringify(firstBody)));
    expect(series(firstBody.chore.recurrence_id)).toHaveLength(8);
  });

  it("takes over an abandoned receipt without creating a second profile chore", async () => {
    const body = { protocol: 2, selection: { memberId: CHILD_A }, title: "Recovered profile chore", due_date: "2026-10-11", difficulty: "easy", frequency: "once", photo_url: null };
    const k = key("takeover");
    d1.insert("IdempotencyRecord", {
      id: "pcd1-abandoned",
      scope: `user:${PARENT_A}`,
      key: k,
      family_id: FAMILY_A,
      user_id: PARENT_A,
      action: "chore.profile.create",
      request_hash: hashIdempotentRequest("chore.profile.create", profileChoreCreateSchema.parse(body)),
      created_at: new Date(0),
      expires_at: new Date(Date.now() + 60_000),
    });

    const first = await createRoute(body, k);
    expect(first.status).toBe(200);
    const replay = await createRoute(body, k);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(d1.count("Chore", "family_id = ? AND assigned_member_id = ?", FAMILY_A, CHILD_A)).toBe(1);
    expect(d1.count("IdempotencyRecord", "key = ?", k)).toBe(1);
  });

  it("persists completion audits privately, undoes the matching chore, and rolls back on audit failure", async () => {
    const first = await createChore(CHILD_A, "First profile completion");
    const second = await createChore(CHILD_A, "Second profile completion");
    expect((await deviceRun("complete", first.id, new Date("2026-10-11T10:00:00.000Z"))).status).toBe(200);
    expect((await deviceRun("complete", second.id, new Date("2026-10-11T10:01:00.000Z"))).status).toBe(200);
    const audits = d1.all<{ actor_user_id: string | null; subject_member_erased: number; metadata: string }>(
      'SELECT * FROM "DeviceAuditEvent" WHERE family_id = ? AND subject_member_id = ? ORDER BY created_at',
      FAMILY_A, CHILD_A,
    );
    expect(audits).toHaveLength(2);
    expect(audits.every((event) => event.actor_user_id === null)).toBe(true);
    expect(audits.every((event) => event.subject_member_erased === 0)).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("@example.test");

    const undo = await deviceRun("undo", first.id, new Date("2026-10-11T10:02:00.000Z"));
    expect(undo).toMatchObject({ status: 200, body: { chore: { id: first.id, status: "pending" }, alreadyOpen: false } });
    expect(chore(first.id).status).toBe("pending");
    expect(chore(second.id).status).toBe("completed");

    // The audit row is in the completion's batch: when it cannot be written,
    // the status change and the receipt roll back with it.
    const rollback = await createChore(CHILD_A, "Rollback profile completion");
    d1.sql.exec(`CREATE TEMP TRIGGER pcd1_audit_fails BEFORE INSERT ON "DeviceAuditEvent"
      WHEN json_extract(NEW.metadata,'$.targetId')='${rollback.id}' BEGIN SELECT RAISE(ABORT,'audit store unavailable'); END`);
    await expect(deviceRun("complete", rollback.id, new Date("2026-10-11T10:03:00.000Z"))).rejects.toThrow(/audit store unavailable/);
    expect(chore(rollback.id).status).toBe("pending");
    expect(d1.count("DeviceAuditEvent", "family_id = ? AND json_extract(metadata,'$.targetId') = ?", FAMILY_A, rollback.id)).toBe(0);
    expect(d1.count("IdempotencyRecord", "scope = ? AND action = ?", `device:${DEVICE_A}`, "device.chore.complete")).toBe(2);
  });

  it("verifies and rejects through the parent route without XP or notification side effects", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const make = async (title: string) => {
      const res = await json(await createRoute({ protocol: 2, selection: { memberId: CHILD_A }, title, due_date: today, difficulty: "easy", frequency: "once", photo_url: null }, key()));
      expect(res.status).toBe(200);
      return res.body.choreId as string;
    };
    const { access } = await deviceAt(new Date());
    const completeOnTablet = (id: string) =>
      DEVICE_COMPLETE(
        routeRequest(`/api/device/chores/${id}/complete`, { body: { protocol: 2, selection: { memberId: CHILD_A } }, headers: { cookie: `fp_device=${access}`, "Idempotency-Key": key("tablet") } }),
        { params: Promise.resolve({ id }) },
      );

    const verified = await make("Parent verifies profile chore");
    expect((await completeOnTablet(verified)).status).toBe(200);
    const xpBefore = d1.get<{ xp: number }>('SELECT xp FROM "User" WHERE id = ?', PARENT_A)!.xp;
    const notificationsBefore = d1.count("Notification", "user_id = ?", PARENT_A);
    const activitiesBefore = d1.count("Activity", "family_id = ?", FAMILY_A);

    const approval = await json(await verify({ choreId: verified, decision: "approve", verificationNotes: "Looks good" }));
    expect(approval).toMatchObject({ status: 200, body: { success: true, gamified: false } });
    expect(chore(verified).status).toBe("verified");
    expect(d1.get<{ xp: number }>('SELECT xp FROM "User" WHERE id = ?', PARENT_A)!.xp).toBe(xpBefore);
    expect(d1.count("Notification", "user_id = ?", PARENT_A)).toBe(notificationsBefore);
    const activity = d1.get<{ user_id: string; description: string; metadata: string }>(
      'SELECT * FROM "Activity" WHERE family_id = ? AND subject_member_id = ? AND type = ?', FAMILY_A, CHILD_A, "chore_verified",
    )!;
    expect(activity.user_id).toBe(PARENT_A);
    expect(activity.description).toContain("Fixture child A");
    expect(activity.metadata).not.toContain("@example.test");
    expect(d1.count("Activity", "family_id = ?", FAMILY_A)).toBe(activitiesBefore + 1);

    const rejected = await make("Parent rejects profile chore");
    expect((await completeOnTablet(rejected)).status).toBe(200);
    const rejection = await json(await verify({ choreId: rejected, decision: "reject", verificationNotes: "Please try again" }));
    expect(rejection).toMatchObject({ status: 200, body: { success: true, rejected: true } });
    expect(chore(rejected)).toMatchObject({ status: "pending", verified_notes: "Please try again", assigned_to: null, assigned_member_id: CHILD_A });
    expect(d1.count("Activity", "family_id = ? AND subject_member_id = ? AND type = ?", FAMILY_A, CHILD_A, "chore_rejected")).toBe(1);
    expect(d1.count("Notification", "user_id = ?", PARENT_A)).toBe(notificationsBefore);

    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', NOON, CHILD_A);
    const unavailable = await json(await verify({ choreId: rejected, decision: "reject", verificationNotes: "No longer available" }));
    expect(unavailable).toMatchObject({ status: 409, body: { code: "MEMBER_PROTOCOL_UNAVAILABLE" } });
    expect(chore(rejected).verified_notes).toBe("Please try again");
  });

  it("keeps profile action rows scoped to the actor household and refuses stale subjects", async () => {
    const row = await createChore(CHILD_A, "Scoped profile chore");
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "completed", row.id);

    // Another household's parent cannot verify it and nothing changes.
    const foreign = await verify({ choreId: row.id, decision: "approve" }, PARENT_B);
    expect(foreign.status).toBe(403);
    expect(chore(row.id).status).toBe("completed");

    // A compatible profile edit is allowed; an incompatible teen age is
    // refused by the migration trigger and leaves the profile untouched.
    d1.run('UPDATE "HouseholdMember" SET age = ? WHERE id = ?', 9, CHILD_A);
    expect(sqlFailure(() => d1.run('UPDATE "HouseholdMember" SET role = ?, age = ? WHERE id = ?', "teen", 9, CHILD_A))).toMatch(
      /Profile chore role and age are incompatible/,
    );
    expect(d1.get('SELECT role, age FROM "HouseholdMember" WHERE id = ?', CHILD_A)).toEqual({ role: "child", age: 9 });

    d1.run('UPDATE "HouseholdMember" SET archived_at = ?, erasure_user_id = ? WHERE id = ?', NOON, PARENT_A, CHILD_A);
    const stale = await json(await verify({ choreId: row.id, decision: "approve" }));
    expect(stale).toMatchObject({ status: 409, body: { code: "MEMBER_PROTOCOL_UNAVAILABLE" } });
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "pending", row.id);
    const device = await deviceRun("complete", row.id, NOON);
    expect(device.status).toBe(409);
    expect(device.body).toMatchObject({ error: { code: "MEMBER_PROTOCOL_UNAVAILABLE" } });
    expect(chore(row.id).status).toBe("pending");
  });

  it("keeps erased profile chore identity sticky while allowing history status edits", async () => {
    const row = await createChore(CHILD_A, "Sticky erased profile chore");
    d1.run('UPDATE "Chore" SET assigned_member_id = NULL, member_subject_erased = 1 WHERE id = ?', row.id);

    // Ordinary history changes remain valid after subject erasure.
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "completed", row.id);
    const pick = () => d1.get('SELECT status, assigned_to, assigned_member_id, member_subject_erased FROM "Chore" WHERE id = ?', row.id);
    expect(pick()).toEqual({ status: "completed", assigned_to: null, assigned_member_id: null, member_subject_erased: 1 });

    // Retained history may not be relinked to an account, even in-household.
    expect(sqlFailure(() => d1.run('UPDATE "Chore" SET assigned_to = ? WHERE id = ?', PARENT_A, row.id))).toMatch(
      /Erased subject cannot be reassigned or restored/,
    );
    expect(pick()).toEqual({ status: "completed", assigned_to: null, assigned_member_id: null, member_subject_erased: 1 });
  });

  it("keeps the subject guards and member index attached to the Chore table", () => {
    const objects = d1.all<{ type: string; name: string; tbl_name: string; sql: string }>(
      `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name IN ('Chore_subject_insert','Chore_subject_update','Chore_family_member_due_idx') ORDER BY name`,
    );
    expect(objects.map(({ type, name, tbl_name }) => ({ type, name, tbl_name }))).toEqual([
      { type: "index", name: "Chore_family_member_due_idx", tbl_name: "Chore" },
      { type: "trigger", name: "Chore_subject_insert", tbl_name: "Chore" },
      { type: "trigger", name: "Chore_subject_update", tbl_name: "Chore" },
    ]);
    expect(objects[0].sql).toMatch(/\("family_id", "assigned_member_id", "due_date"\)/);
    expect(objects[1].sql).toContain("HouseholdMember");
  });
});
