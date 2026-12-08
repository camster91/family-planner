/**
 * Assistant confirmation and lost-response recovery on D1 (ported from the
 * PostgreSQL assistant-confirmation.integration.test.ts, retire-postgres
 * step 3).
 *
 * Real signed source proofs over the D1 Today context (the pattern in
 * scripts/cloudflare/fixtures/chore-create.ts) and real delete-target proofs,
 * driven through the D1 writers the routes use: mutateD1Event, createD1Note,
 * createD1List, deleteD1List and createD1Chore. Covers what
 * scripts/cloudflare/fixtures/assistant-actions.ts does not: a changed source
 * refused before the effect, a changed delete target refused, replay after
 * the source lease ends, refusal after a token_version bump, a foreign
 * delete, and a compact profile-chore receipt that replays without
 * recreating its chore.
 */
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { POST as CONFIRM } from "@/app/api/assistant/actions/confirm/route";
import { defaultFeatures, normalizeFeatures } from "@/lib/features";
import type { AssistantConfirmationKind } from "@/lib/assistant-reference-contract";
import { referenceAssistantToday, type AssistantSourceRow } from "@/lib/assistant-references";
import { assistantSourceGuard, AssistantSourceRefused, issueAssistantSourceProof } from "@/lib/assistant-source-proof";
import { assistantDeleteTargetGuard } from "@/lib/assistant-delete-target";
import { IDEMPOTENCY_MAX_BODY_CHARS } from "@/lib/idempotency";
import { profileChoreCreateSchema } from "@/lib/chore-profile";
import { loadD1AssistantTodayContext } from "@/lib/cloudflare/assistant-context";
import { reviewD1DeleteTarget } from "@/lib/cloudflare/assistant-delete-target";
import { mutateD1Event } from "@/lib/cloudflare/event-mutations";
import { createD1Note } from "@/lib/cloudflare/notes-projects";
import { createD1List } from "@/lib/cloudflare/list-write";
import { deleteD1List } from "@/lib/cloudflare/list-delete";
import { createD1Chore } from "@/lib/cloudflare/chore-create";
import type { NativeD1 } from "@/lib/cloudflare/read-client";

const FAMILY = "confirmation-d1-family";
const USER = "confirmation-d1-parent";
const FOREIGN_FAMILY = "confirmation-d1-foreign";
const FOREIGN_USER = "confirmation-d1-foreign-parent";
const actor = { userId: USER, familyId: FAMILY, role: "parent", generation: 0 };
// The write-time lease check runs in SQLite against the real wall clock, so
// the fake JavaScript clock starts at the real time; later() only moves the
// JavaScript clock, which is all a replay reads.
let observed = new Date();
const gates = [
  "FAMILY_ASSISTANT_CONFIRMATION_READY",
  "FAMILY_ASSISTANT_REFERENCES_READY",
  "ASSISTANT_TODAY_ENABLED",
  "HOUSEHOLD_PROFILE_CHORE_ENABLED",
  "HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY",
] as const;

describe("canonical assistant confirmation and lost-response recovery (D1)", () => {
  const d1 = useD1();
  const saved = gates.map((key) => process.env[key]);
  const features = { ...defaultFeatures(), notes: true, lists: true, calendar: true, chores: true, meals: false, inventory: false };

  beforeAll(() => {
    for (const key of gates) process.env[key] = "1";
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterAll(() => {
    gates.forEach((key, index) => {
      if (saved[index] === undefined) delete process.env[key];
      else process.env[key] = saved[index];
    });
    jest.restoreAllMocks();
  });
  beforeEach(() => {
    observed = new Date();
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"],
      now: observed,
    });
    d1.seed.household({ id: FAMILY, name: "Fabricated confirmation household", features, members: [{ id: USER, role: "parent", name: "Synthetic parent" }] });
    d1.seed.household({ id: FOREIGN_FAMILY, name: "Synthetic foreign household", features, members: [{ id: FOREIGN_USER, role: "parent" }] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  // Routes send bodies as JSON; a replay reads the stored JSON text.
  const wire = (body: unknown) => JSON.parse(JSON.stringify(body));
  // After a token_version bump a write is refused: a 401/403 result or, for
  // writers that renew the source owner first, AssistantSourceRefused.
  async function expectRefused(run: () => Promise<{ status: number; replayed: boolean }>) {
    const outcome = await run().then((result) => result, (error: unknown) => error);
    if (outcome instanceof AssistantSourceRefused) return;
    expect(outcome).toMatchObject({ replayed: false });
    expect([401, 403]).toContain((outcome as { status: number }).status);
  }
  const later = () => jest.setSystemTime(observed.getTime() + 120000);
  const bumpTokenVersion = () => d1.run('UPDATE "User" SET token_version = 1 WHERE id = ?', USER);

  async function sourceGuard(kind: AssistantConfirmationKind, owner = actor) {
    return assistantSourceGuard({ headers: new Headers({ "X-Assistant-Source-Proof": await sourceProof(kind, owner) }) }, owner, kind)!;
  }

  async function sourceProof(kind: AssistantConfirmationKind, owner = actor) {
    let rows: AssistantSourceRow[] = [];
    const input = {
      ...owner,
      // The D1 source checks recompute Today from the clock at write time.
      serverNow: new Date(),
      localNow: new Date(),
      viewerTimeZone: "UTC",
      surface: "person" as const,
      materializeSeries: false,
      onSources(value: AssistantSourceRow[]) {
        rows = value;
      },
    };
    const context = await loadD1AssistantTodayContext(input, d1.db as unknown as NativeD1);
    const snapshot = referenceAssistantToday(context, rows, input);
    if (!snapshot) throw new Error("Fixture source missing");
    const stored = d1.get<{ features: string }>('SELECT features FROM "Family" WHERE id = ?', owner.familyId)!;
    return issueAssistantSourceProof(owner, kind, snapshot.context, snapshot.catalog, normalizeFeatures(JSON.parse(stored.features)));
  }

  it("refuses a changed canonical source before the effect, then replays a committed event after source expiry", async () => {
    d1.insert("Event", { id: "confirmation-d1-source", family_id: FAMILY, created_by: USER, title: "Fixture source", start_time: observed, end_time: new Date(observed.getTime() + 3600000), event_type: "other" });
    const old = await sourceGuard("event_create");
    d1.run('UPDATE "Event" SET title = ? WHERE id = ?', "Changed source", "confirmation-d1-source");
    const input = { title: "Reviewed future event", start_time: "2026-11-01T12:00:00.000Z", event_type: "other" as const };
    const eventActor = { ...actor, name: "Synthetic parent" };
    await expect(mutateD1Event(eventActor, { kind: "create", input }, null, { database: d1.db, sourceGuard: old })).rejects.toBeInstanceOf(AssistantSourceRefused);
    expect(d1.count("Event", "family_id = ? AND title = ?", FAMILY, input.title)).toBe(0);

    const current = await sourceGuard("event_create");
    const run = () => mutateD1Event(eventActor, { kind: "create", input }, "confirmation-d1-event", { database: d1.db, sourceGuard: current });
    const first = await run();
    expect(first.status).toBeLessThan(300);
    later();
    const replay = await run();
    expect(replay.replayed).toBe(true);
    expect(wire(replay.body)).toEqual(wire(first.body));
    expect(d1.count("Event", "family_id = ? AND title = ?", FAMILY, input.title)).toBe(1);

    bumpTokenVersion();
    await expectRefused(run);
  });

  it("keeps exact long note and list receipts, refuses changed keys and renews original authority before replay", async () => {
    const note = { title: "Synthetic review note", body: "x".repeat(IDEMPOTENCY_MAX_BODY_CHARS + 1), color: "blue" };
    const noteGuard = await sourceGuard("note_create");
    const runNote = (body = note) => createD1Note(actor, body, "confirmation-d1-note", noteGuard, d1.db);
    const first = await runNote();
    expect(first.status).toBe(201);
    expect((first.body as { note: { body: string } }).note.body).toHaveLength(note.body.length);
    const replay = await runNote();
    expect(replay.replayed).toBe(true);
    expect(wire(replay.body)).toEqual(wire(first.body));
    await expect(runNote({ ...note, title: "Changed payload" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });

    const list = { name: "Synthetic supplies", type: "custom" as const };
    const listGuard = await sourceGuard("list_create");
    const runList = () => createD1List(actor, list, "confirmation-d1-list", listGuard, d1.db);
    const listFirst = await runList();
    expect(listFirst.status).toBeLessThan(300);
    expect(wire((await runList()).body)).toEqual(wire(listFirst.body));
    expect(d1.count("List", "family_id = ? AND name = ?", FAMILY, list.name)).toBe(1);

    bumpTokenVersion();
    await expectRefused(runNote);
    await expectRefused(runList);
  });

  it("refuses changed list contents even when Today is unchanged, then recovers the exact deletion receipt after deletion and expiry", async () => {
    const listId = "confirmation-d1-delete-list", itemId = "confirmation-d1-delete-item";
    d1.insert("List", { id: listId, family_id: FAMILY, created_by: USER, name: "Synthetic deletion review", type: "custom" });
    d1.insert("ListItem", { id: itemId, list_id: listId, added_by: USER, content: "Original fixture item" });
    const source = await sourceGuard("list_delete");
    const targetGuard = async () => {
      const review = await reviewD1DeleteTarget(actor, "list_delete", listId, source, d1.db);
      expect(review.status).toBe(200);
      const proof = (review.body as { target: { proof: string } }).target.proof;
      return assistantDeleteTargetGuard({ headers: new Headers({ "X-Assistant-Target-Proof": proof }) }, actor, "list_delete", listId, true)!;
    };
    const old = await targetGuard();
    d1.run('UPDATE "ListItem" SET content = ? WHERE id = ?', "Changed after review", itemId);
    await expect(deleteD1List(actor, listId, null, { database: d1.db, sourceGuard: source, targetGuard: old })).rejects.toBeInstanceOf(AssistantSourceRefused);
    expect(d1.count("List", "id = ?", listId)).toBe(1);
    expect(d1.count("ListItem", "id = ?", itemId)).toBe(1);

    const current = await targetGuard();
    const run = () => deleteD1List(actor, listId, "confirmation-d1-delete", { database: d1.db, sourceGuard: source, targetGuard: current });
    const first = await run();
    expect(first).toMatchObject({ status: 200, body: { success: true } });
    expect(d1.count("List", "id = ?", listId)).toBe(0);
    expect(d1.count("ListItem", "id = ?", itemId)).toBe(0);
    later();
    expect(await run()).toMatchObject({ status: 200, body: { success: true }, replayed: true });

    bumpTokenVersion();
    await expectRefused(run);
  });

  it("confirms a reviewed deletion through the route with the proofs carried in the body", async () => {
    const listId = "confirmation-d1-route-list";
    d1.insert("List", { id: listId, family_id: FAMILY, created_by: USER, name: "Synthetic route deletion", type: "custom" });
    const proof = await sourceProof("list_delete");
    const guard = assistantSourceGuard({ headers: new Headers({ "X-Assistant-Source-Proof": proof }) }, actor, "list_delete")!;
    const review = await reviewD1DeleteTarget(actor, "list_delete", listId, guard, d1.db);
    expect(review.status).toBe(200);
    const targetProof = (review.body as { target: { proof: string } }).target.proof;
    const confirm = (body: Record<string, unknown>) =>
      CONFIRM(routeRequest("/api/assistant/actions/confirm", {
        as: USER,
        headers: { "Idempotency-Key": "confirmation-d1-route-key" },
        body,
      }));
    // A deletion without its reviewed target proof never runs.
    const unreviewed = await confirm({ kind: "list_delete", sourceProof: proof, body: { listId } });
    expect(unreviewed.status).toBeGreaterThanOrEqual(400);
    expect(d1.count("List", "id = ?", listId)).toBe(1);
    const confirmed = await confirm({ kind: "list_delete", sourceProof: proof, targetProof, body: { listId } });
    expect(confirmed.status).toBe(200);
    expect(d1.count("List", "id = ?", listId)).toBe(0);
  });

  it("does not review or delete another household's list through either sourced or ordinary writers", async () => {
    const foreignList = "confirmation-d1-foreign-list";
    d1.insert("List", { id: foreignList, family_id: FOREIGN_FAMILY, created_by: FOREIGN_USER, name: "Foreign fixture list", type: "custom" });
    const source = await sourceGuard("list_delete");
    // No snapshot exists for a foreign target: the review is refused the same
    // way as a changed source, with nothing about the list disclosed.
    await expect(reviewD1DeleteTarget(actor, "list_delete", foreignList, source, d1.db)).rejects.toBeInstanceOf(AssistantSourceRefused);
    const result = await deleteD1List(actor, foreignList, null, { database: d1.db });
    expect([403, 404]).toContain(result.status);
    expect(d1.count("List", "id = ?", foreignList)).toBe(1);
  });

  it("keeps a sourced email-free profile separate from the actor and recovers a compact receipt without recreating its chore", async () => {
    const profileId = "confirmation-d1-profile";
    d1.insert("HouseholdMember", { id: profileId, family_id: FAMILY, name: "Synthetic email-free child", role: "child", age: 3 });
    const input = profileChoreCreateSchema.parse({
      protocol: 2,
      selection: { memberId: profileId },
      title: "Synthetic profile task",
      due_date: "2026-11-01",
      frequency: "once",
      difficulty: "easy",
    });
    const source = await sourceGuard("chore_create");
    const revision = () => d1.get<{ revision: number }>('SELECT revision FROM "HouseholdMember" WHERE id = ?', profileId)!.revision;
    const reviewed = revision();
    const run = (key: string, expectedRevision: number) =>
      createD1Chore(actor, { kind: "profile", input, expectedRevision }, key, { database: d1.db, sourceGuard: source, compact: true });

    d1.run('UPDATE "HouseholdMember" SET name = ?, revision = revision + 1 WHERE id = ?', "Changed profile label", profileId);
    const conflict = await run("confirmation-d1-chore-stale", reviewed).then((r) => r, (error: unknown) => error);
    expect(JSON.stringify(conflict)).toContain("PROFILE_TARGET_CONFLICT");
    expect(d1.count("Chore", "family_id = ? AND title = ?", FAMILY, input.title)).toBe(0);

    const first = await run("confirmation-d1-chore", reviewed + 1);
    expect(first.body).toEqual({ choreId: expect.any(String), choreGeneration: expect.any(String) });
    const choreId = (first.body as { choreId: string }).choreId;
    expect(d1.get('SELECT created_by, assigned_to, assigned_member_id FROM "Chore" WHERE id = ?', choreId))
      .toEqual({ created_by: USER, assigned_to: null, assigned_member_id: profileId });

    later();
    d1.run('UPDATE "HouseholdMember" SET archived_at = ?, revision = revision + 1 WHERE id = ?', Date.now(), profileId);
    const replay = await run("confirmation-d1-chore", reviewed + 1);
    expect(replay.replayed).toBe(true);
    expect(wire(replay.body)).toEqual(wire(first.body));
    expect(d1.count("Chore", "family_id = ? AND title = ?", FAMILY, input.title)).toBe(1);
  });
});
