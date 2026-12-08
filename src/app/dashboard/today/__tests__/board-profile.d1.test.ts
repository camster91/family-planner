/**
 * Protocol-aware Today board reader on D1 (ported from the PostgreSQL
 * board-profile.integration.test.ts). Runs the production loadTodayBoard D1
 * branch (readD1TodayBoard) and the D1 home summary (readD1HomeSummary, which
 * the Today page uses on D1 instead of loadHomeSummary) on the real
 * migrations. The profile feature is enabled only inside the reader calls
 * that need protocol 2.
 */
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { choresDueTodayByPerson } from "@/components/fridge/board-model";
import { readD1HomeSummary } from "@/lib/cloudflare/today-home";
import { loadTodayBoard } from "../board-snapshot";

const FAMILY_A = "fx_today_profile_family_a";
const FAMILY_B = "fx_today_profile_family_b";
const PARENT_A = "fx_today_profile_parent_a";
const MAP_USER = "fx_today_profile_map_user";
const LINK_USER = "fx_today_profile_link_user";
const PARENT_B = "fx_today_profile_parent_b";

const CHILD_A = "fx_today_profile_child_a";
const TEEN_A = "fx_today_profile_teen_a";
const PARENT_PROFILE_A = "fx_today_profile_parent_profile_a";
const ARCHIVED_A = "fx_today_profile_archived_a";
const MAPPED_A = "fx_today_profile_mapped_a";
const LINKED_A = "fx_today_profile_linked_a";
const ERASED_A = "fx_today_profile_erased_a";
const CHILD_B = "fx_today_profile_child_b";

const PROFILE_CHILD_CHORE = "fx_today_profile_chore_child";
const PROFILE_TEEN_CHORE = "fx_today_profile_chore_teen";
const PROFILE_PARENT_CHORE = "fx_today_profile_chore_parent";
const ARCHIVED_CHORE = "fx_today_profile_chore_archived";
const MAPPED_CHORE = "fx_today_profile_chore_mapped";
const LINKED_CHORE = "fx_today_profile_chore_linked";
const ERASED_CHORE = "fx_today_profile_chore_erased";
const ACCOUNT_CHORE = "fx_today_profile_chore_account";
const FOREIGN_CHORE = "fx_today_profile_chore_foreign";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DUE = new Date("2026-10-11T00:00:00.000Z");

async function withProfileGate<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
  const previous = process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED;
  const previousRollback = process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY;
  if (enabled) {
    process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = "1";
    process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY = "1";
  } else {
    delete process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED;
    delete process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY;
  }
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED;
    else process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED = previous;
    if (previousRollback === undefined) delete process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY;
    else process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY = previousRollback;
  }
}

describe("Today profile subjects on D1", () => {
  const d1 = useD1();
  type Options = Parameters<typeof loadTodayBoard>[1];
  const load = (options: Options) => loadTodayBoard(d1.db as unknown as Parameters<typeof loadTodayBoard>[0], options);
  const profileChore = (id: string, familyId: string, title: string, memberId: string, createdBy: string, due = DUE) => ({
    id, family_id: familyId, title, assigned_to: null, assigned_member_id: memberId, member_subject_erased: false, due_date: due, created_by: createdBy,
  });

  beforeAll(() => {
    if (process.env.HOUSEHOLD_PROFILE_CHORE_ENABLED === "1" || process.env.HOUSEHOLD_PROFILE_CHORE_ROLLBACK_READY === "1")
      throw new Error("Today profile board suite must start with the profile gate off.");
  });

  beforeEach(() => {
    d1.seed.household({
      id: FAMILY_A,
      name: "Today profile A",
      members: [
        { id: PARENT_A, role: "parent", name: "Fixture Today parent" },
        { id: MAP_USER, role: "parent", name: "Fixture mapped account" },
        { id: LINK_USER, role: "parent", name: "Fixture linked account" },
      ],
    });
    d1.seed.household({ id: FAMILY_B, name: "Today profile B", members: [{ id: PARENT_B, role: "parent", name: "Fixture other household parent" }] });
    d1.insert("HouseholdMember", [
      { id: CHILD_A, family_id: FAMILY_A, name: "Profile child", role: "child", age: 8, board_color: "purple" },
      { id: TEEN_A, family_id: FAMILY_A, name: "Profile teen", role: "teen", age: 15, board_color: "sky" },
      { id: PARENT_PROFILE_A, family_id: FAMILY_A, name: "Profile parent", role: "parent", age: 32, board_color: "orange" },
      { id: ARCHIVED_A, family_id: FAMILY_A, name: "Archived profile", role: "child", age: 7, board_color: "red" },
      { id: MAPPED_A, family_id: FAMILY_A, name: "Mapped profile", role: "child", age: 9, board_color: "green" },
      { id: LINKED_A, family_id: FAMILY_A, name: "Linked profile", role: "teen", age: 16, board_color: "pink" },
      { id: ERASED_A, family_id: FAMILY_A, name: "Erased profile", role: "child", age: 6, board_color: "yellow" },
      { id: CHILD_B, family_id: FAMILY_B, name: "Foreign profile", role: "child", age: 8, board_color: "indigo" },
    ]);
    d1.insert("Chore", [
      profileChore(PROFILE_CHILD_CHORE, FAMILY_A, "Profile child chore", CHILD_A, PARENT_A),
      profileChore(PROFILE_TEEN_CHORE, FAMILY_A, "Profile teen chore", TEEN_A, PARENT_A),
      profileChore(PROFILE_PARENT_CHORE, FAMILY_A, "Profile parent chore", PARENT_PROFILE_A, PARENT_A),
      profileChore(ARCHIVED_CHORE, FAMILY_A, "Archived profile chore", ARCHIVED_A, PARENT_A),
      profileChore(MAPPED_CHORE, FAMILY_A, "Mapped profile chore", MAPPED_A, PARENT_A),
      profileChore(LINKED_CHORE, FAMILY_A, "Linked profile chore", LINKED_A, PARENT_A),
      profileChore(ERASED_CHORE, FAMILY_A, "Erased profile chore", ERASED_A, PARENT_A),
      { id: ACCOUNT_CHORE, family_id: FAMILY_A, title: "Account chore", assigned_to: PARENT_A, assigned_member_id: null, member_subject_erased: false, due_date: DUE, created_by: PARENT_A },
      profileChore(FOREIGN_CHORE, FAMILY_B, "Foreign household chore", CHILD_B, PARENT_B),
    ]);
    d1.insert("HouseholdMemberLegacyMapping", { user_id: MAP_USER, member_id: MAPPED_A, family_id: FAMILY_A });
    d1.insert("HouseholdMemberAccountLink", { member_id: LINKED_A, user_id: LINK_USER, family_id: FAMILY_A, verified_at: NOW });
    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', NOW, ARCHIVED_A);
    d1.run('UPDATE "HouseholdMember" SET archived_at = ?, erasure_user_id = ? WHERE id = ?', NOW, PARENT_A, ERASED_A);
    d1.run('UPDATE "Chore" SET assigned_member_id = NULL, member_subject_erased = 1 WHERE id = ?', ERASED_CHORE);
  });

  it("reads active unlinked profiles across child, teen, and parent ages with typed matching and privacy-safe DTOs", async () => {
    const board = await withProfileGate(true, () => load({ familyId: FAMILY_A, audience: "device", memberProtocol: 2, now: NOW }));

    expect(board.memberProtocol).toBe(2);
    expect(board.protocolError).toBeUndefined();
    const profileIds = (rows: Array<{ subject?: { kind: string; memberId?: string } | null }>) =>
      rows.map((row) => (row.subject?.kind === "profile" ? row.subject.memberId : null)).filter((id): id is string => !!id).sort();
    expect(profileIds(board.members)).toEqual([CHILD_A, TEEN_A, PARENT_PROFILE_A].sort());
    expect(profileIds(board.chores)).toEqual([CHILD_A, TEEN_A, PARENT_PROFILE_A].sort());
    expect(board.chores.some((chore) => chore.id === ACCOUNT_CHORE && chore.subject?.kind === "account")).toBe(true);
    const choreIds = board.chores.map((chore) => chore.id);
    for (const hidden of [ARCHIVED_CHORE, MAPPED_CHORE, LINKED_CHORE, ERASED_CHORE, FOREIGN_CHORE]) expect(choreIds).not.toContain(hidden);
    const memberIds = board.members.map((member) => member.id);
    for (const hidden of [ARCHIVED_A, MAPPED_A, LINKED_A, ERASED_A]) expect(memberIds).not.toContain(`profile:${hidden}`);

    for (const member of board.members) {
      expect(Object.keys(member).sort()).toEqual(["color", "id", "name", "subject"]);
      if (member.subject)
        expect(Object.keys(member.subject).sort()).toEqual(member.subject.kind === "profile" ? ["color", "kind", "memberId", "name"] : ["accountId", "kind", "name"]);
    }
    for (const chore of board.chores) {
      expect(Object.keys(chore).sort()).toEqual(
        chore.subject?.kind === "profile"
          ? ["actionAvailability", "dueDay", "icon", "id", "status", "subject", "title"]
          : ["assigneeId", "dueDay", "icon", "id", "status", "subject", "title"],
      );
      if (chore.subject?.kind === "profile") {
        expect(chore.actionAvailability).toEqual({
          state: "active",
          requiresCompatibleClient: false,
          actions: { complete: true, undo: true, verify: true, reject: true },
        });
      }
      if (chore.subject)
        expect(Object.keys(chore.subject).sort()).toEqual(chore.subject.kind === "profile" ? ["color", "kind", "memberId", "name"] : ["accountId", "kind", "name"]);
    }
    expect(JSON.stringify(board)).not.toContain("@example.test");

    const grouped = choresDueTodayByPerson(board.chores, board.members, NOW);
    expect(grouped.map((group) => group.member.name).sort()).toEqual(["Fixture Today parent", "Profile child", "Profile teen", "Profile parent"].sort());
    expect(grouped.find((group) => group.member.name === "Profile child")?.open.map((chore) => chore.id)).toEqual([PROFILE_CHILD_CHORE]);
  });

  it("returns a stable protocol-1 refusal instead of dropping stored profile rows", async () => {
    const board = await withProfileGate(true, () => load({ familyId: FAMILY_A, role: "parent", memberProtocol: 1, now: NOW }));
    expect(board.memberProtocol).toBe(1);
    expect(board.protocolError).toEqual({ code: "MEMBER_PROTOCOL_UNAVAILABLE", recovery: "refresh-and-retain-pending", requiredProtocol: 2, receivedProtocol: 1 });
    expect(board.chores.some((chore) => chore.id === PROFILE_CHILD_CHORE)).toBe(false);
    expect(board.chores.some((chore) => chore.id === ACCOUNT_CHORE)).toBe(true);
    expect(board.members.some((member) => member.id === `profile:${CHILD_A}`)).toBe(false);
  });

  it("keeps the same refusal after a profile-gate rollback and refuses protocol 2 while the gate is off", async () => {
    const legacy = await withProfileGate(false, () => load({ familyId: FAMILY_A, role: "parent", memberProtocol: 1, now: NOW }));
    expect(legacy.protocolError?.code).toBe("MEMBER_PROTOCOL_UNAVAILABLE");
    expect(legacy.memberProtocol).toBe(1);

    const unavailable = await withProfileGate(false, () => load({ familyId: FAMILY_A, role: "parent", memberProtocol: 2, now: NOW }));
    expect(unavailable.protocolError?.code).toBe("MEMBER_PROTOCOL_UNAVAILABLE");
    expect(unavailable.memberProtocol).toBe(2);
    expect(unavailable.chores.some((chore) => chore.id === PROFILE_CHILD_CHORE)).toBe(false);
  });

  it("detects a profile chore after the bounded board and home-summary caps", async () => {
    d1.run('DELETE FROM "Chore" WHERE id = ?', FOREIGN_CHORE);
    const accountIds = Array.from({ length: 120 }, (_, index) => `fx_today_profile_cap_account_${String(index).padStart(2, "0")}`);
    d1.insert("Chore", accountIds.map((id) => ({ id, family_id: FAMILY_B, title: "Capped account chore", assigned_to: PARENT_B, assigned_member_id: null, member_subject_erased: false, due_date: DUE, created_by: PARENT_B })));
    d1.insert("Chore", profileChore("fx_today_profile_cap_profile", FAMILY_B, "Capped profile chore", CHILD_B, PARENT_B));

    const board = await withProfileGate(true, () => load({ familyId: FAMILY_B, role: "parent", memberProtocol: 1, now: NOW }));
    expect(board.protocolError?.code).toBe("MEMBER_PROTOCOL_UNAVAILABLE");
    expect(board.chores.some((chore) => chore.id === "fx_today_profile_cap_profile")).toBe(false);
    expect(board.chores).toHaveLength(80);

    const home = await withProfileGate(true, () => readD1HomeSummary(FAMILY_B, "parent", NOW, 1, d1.db));
    expect(home.protocolError?.code).toBe("MEMBER_PROTOCOL_UNAVAILABLE");
    expect(home.chores.some((chore) => chore.id === "fx_today_profile_cap_profile")).toBe(false);
    expect(home.chores).toHaveLength(120);

    const rollback = await withProfileGate(false, () => load({ familyId: FAMILY_B, role: "parent", memberProtocol: 1, now: NOW }));
    expect(rollback.protocolError?.code).toBe("MEMBER_PROTOCOL_UNAVAILABLE");

    d1.run(`DELETE FROM "Chore" WHERE id IN (${[...accountIds, "fx_today_profile_cap_profile"].map(() => "?").join(",")})`, ...accountIds, "fx_today_profile_cap_profile");
    const inactiveMember = "fx_today_profile_cap_inactive_member";
    d1.insert("HouseholdMember", { id: inactiveMember, family_id: FAMILY_B, name: "Archived cap profile", role: "child", age: 8, board_color: "red" });
    d1.insert("Chore", [
      profileChore("fx_today_profile_cap_inactive_chore", FAMILY_B, "Archived cap chore", inactiveMember, PARENT_B),
      profileChore("fx_today_profile_cap_out_of_window", FAMILY_B, "Out of window cap chore", CHILD_B, PARENT_B, new Date("2026-12-01T00:00:00.000Z")),
      profileChore("fx_today_profile_cap_foreign", FAMILY_A, "Foreign cap chore", CHILD_A, PARENT_A),
    ]);
    d1.run('UPDATE "HouseholdMember" SET archived_at = ? WHERE id = ?', NOW, inactiveMember);
    const noFalseRefusal = await withProfileGate(true, () => load({ familyId: FAMILY_B, role: "parent", memberProtocol: 1, now: NOW }));
    expect(noFalseRefusal.protocolError).toBeUndefined();
    const noFalseHomeRefusal = await withProfileGate(true, () => readD1HomeSummary(FAMILY_B, "parent", NOW, 1, d1.db));
    expect(noFalseHomeRefusal.protocolError).toBeUndefined();
  });

  it("changes version only for owned profile-board changes", async () => {
    const read = () => withProfileGate(true, () => load({ familyId: FAMILY_A, role: "parent", memberProtocol: 2, now: NOW }));
    const first = await read();
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "completed", FOREIGN_CHORE);
    expect((await read()).version).toBe(first.version);
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "completed", PROFILE_CHILD_CHORE);
    expect((await read()).version).not.toBe(first.version);
  });
});
