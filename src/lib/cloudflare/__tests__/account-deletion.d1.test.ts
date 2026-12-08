/**
 * Account and household deletion on D1 (ported from the PostgreSQL
 * account-deletion.integration.test.ts, retire-postgres step 3).
 *
 * scripts/cloudflare/fixtures/account-deletion.ts (workerd D1) already covers
 * household-scoped deletion options, the second-parent block, member removal,
 * content handover to the earliest remaining parent, historical households,
 * personal import provenance, the only-parent refusal, a forced FK failure
 * rolling back, and R2 object removal. This suite covers what it does not:
 *
 * - every D1 table with a family_id column is on the whole-household delete
 *   list, and a delete leaves no row of the household in any of them while
 *   the other household is unchanged and a retry converges;
 * - account erasure deletes the copied profile and its links, erases the
 *   profile from activity, and keeps an unlinked profile;
 * - household removal archives the profile, detaches its links and clears
 *   the account's membership (new token_version), keeping household history;
 * - a later account deletion erases the detached profile;
 * - contradictory identities, or a profile held by another account, are
 *   refused before any effect and revoke nothing at the calendar provider;
 * - a child deleting their account keeps the household and the parent's rows.
 *
 * Not ported: the PostgreSQL connection-level failure injection (Proxy over
 * prisma.$transaction) and the concurrent opposite-household erasure race;
 * D1 has no interactive transactions, and the fixture's forced FK failure
 * covers batch rollback.
 */
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { defaultFeatures } from "@/lib/features";
import {
  D1_HOUSEHOLD_DELETE_TABLES,
  deleteD1Household,
  deleteD1MemberAccount,
  removeD1HouseholdMember,
} from "../account-deletion";

const fam = (h: string) => `addel-fam-${h}`;
const uid = (h: string, who: string) => `addel-${h}-${who}`;
const id = (h: string, name: string) => `addel-${h}-${name}`;
const seededAt = new Date("2026-09-20T12:00:00Z");

describe("account deletion on D1", () => {
  const d1 = useD1();
  const revoked: string[] = [];
  const deps = () => ({
    database: d1.db,
    now: () => new Date("2026-10-10T12:00:00Z"),
    removeObject: async () => undefined,
    revokeCalendarGrant: async (grant: { id: string }) => {
      revoked.push(grant.id);
    },
  });

  const familyTables = () =>
    d1.all<{ t: string }>(
      `SELECT m.name AS t FROM sqlite_master m JOIN pragma_table_info(m.name) p
       WHERE m.type = 'table' AND p.name = 'family_id' ORDER BY m.name`,
    ).map((row) => row.t);
  /** Every row of household h in every family_id table (plus its users). */
  const rowsOf = (h: string) => {
    const out: Record<string, unknown[]> = {};
    for (const table of familyTables()) {
      const rows = d1.all(`SELECT * FROM "${table}" WHERE family_id = ? ORDER BY rowid`, fam(h));
      if (rows.length) out[table] = rows;
    }
    const family = d1.all('SELECT * FROM "Family" WHERE id = ?', fam(h));
    if (family.length) out.Family = family;
    return out;
  };

  function seed(h: string) {
    const parent = uid(h, "parent"), teen = uid(h, "teen"), child = uid(h, "child");
    d1.seed.household({
      id: fam(h),
      name: `Household ${h.toUpperCase()}`,
      features: { ...defaultFeatures(), projects: true, notes: true },
      members: [
        { id: parent, role: "parent", name: "Parent" },
        { id: teen, role: "teen", name: "Teen" },
        { id: child, role: "child", name: "Child" },
      ],
    });
    d1.run('UPDATE "User" SET created_at = ? WHERE id = ?', seededAt.getTime(), parent);
    d1.insert("HouseholdMember", { id: id(h, "member"), family_id: fam(h), name: "Fixture child", role: "child" });
    d1.insert("HouseholdMemberLegacyMapping", { member_id: id(h, "member"), user_id: child, family_id: fam(h) });
    d1.insert("HouseholdMemberAccountLink", { member_id: id(h, "member"), user_id: child, family_id: fam(h), verified_at: seededAt });
    d1.insert("Activity", { id: id(h, "act"), family_id: fam(h), user_id: parent, type: "chore_completed", title: "Done", subject_member_id: id(h, "member") });
    d1.insert("CalendarConnection", { id: id(h, "conn"), family_id: fam(h), user_id: parent, provider: "google" });
    d1.insert("Event", [
      { id: id(h, "event"), family_id: fam(h), title: "Dentist", start_time: seededAt, end_time: seededAt, created_by: parent },
      { id: id(h, "event-imported"), family_id: fam(h), title: "Synced", start_time: seededAt, end_time: seededAt, created_by: parent, source_connection_id: id(h, "conn") },
    ]);
    d1.insert("CalendarEventLink", { id: id(h, "link"), family_id: fam(h), connection_id: id(h, "conn"), event_id: id(h, "event"), external_id: id(h, "external") });
    d1.insert("Chore", [
      { id: id(h, "chore"), family_id: fam(h), title: "Child chore", due_date: seededAt, created_by: child, assigned_to: child },
      { id: id(h, "chore-parent"), family_id: fam(h), title: "Parent chore", due_date: seededAt, created_by: parent, assigned_to: parent },
    ]);
    d1.insert("List", { id: id(h, "list"), family_id: fam(h), name: "Groceries", type: "grocery", created_by: parent });
    d1.insert("ListItem", { id: id(h, "item"), list_id: id(h, "list"), content: "Milk", added_by: parent });
    d1.insert("Project", { id: id(h, "proj"), family_id: fam(h), name: "Garden", created_by: parent });
    d1.insert("PinnedNote", { id: id(h, "note"), family_id: fam(h), title: "Wifi", body: "Ask a parent", created_by: parent });
    d1.insert("AppFeedback", [
      { id: id(h, "feedback-child"), family_id: fam(h), user_id: child, request_id: id(h, "req-child"), kind: "idea", title: "Child", details: "Child feedback", page: "/" },
      { id: id(h, "feedback-parent"), family_id: fam(h), user_id: parent, request_id: id(h, "req-parent"), kind: "idea", title: "Parent", details: "Parent feedback", page: "/" },
    ]);
  }

  beforeEach(() => {
    revoked.length = 0;
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    jest.spyOn(console, "info").mockImplementation(() => undefined);
    seed("a");
    seed("b");
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("puts every D1 table with a family_id column on the whole-household delete list", () => {
    const listed = new Set(D1_HOUSEHOLD_DELETE_TABLES);
    expect(familyTables().filter((table) => table !== "User" && !listed.has(table))).toEqual([]);
  });

  it("whole-household delete removes every row of A in every family_id table, keeps B unchanged and converges on retry", async () => {
    const beforeB = rowsOf("b");
    const result = await deleteD1Household(fam("a"), uid("a", "parent"), deps());
    expect(result).toMatchObject({ mode: "household", deleted: true, membersRemoved: 3 });
    expect(rowsOf("a")).toEqual({});
    expect(d1.count("User", "id IN (?, ?, ?)", uid("a", "parent"), uid("a", "teen"), uid("a", "child"))).toBe(0);
    expect(rowsOf("b")).toEqual(beforeB);
    expect(revoked).toEqual([id("a", "conn")]);

    const again = await deleteD1Household(fam("a"), uid("a", "parent"), deps()).then((r) => r, (error: unknown) => error);
    expect(JSON.stringify(again)).not.toContain('"deleted":true');
    expect(rowsOf("b")).toEqual(beforeB);
  });

  it("is refused while another parent exists, and nothing changes", async () => {
    d1.seed.user({ id: uid("a", "parent2"), role: "parent", family_id: fam("a"), name: "P2" });
    const before = rowsOf("a");
    await expect(deleteD1Household(fam("a"), uid("a", "parent"), deps())).rejects.toMatchObject({ code: "OTHER_PARENTS_EXIST" });
    expect(rowsOf("a")).toEqual(before);
    expect(revoked).toEqual([]);
  });

  it("account erasure deletes the copied profile and links without changing another household", async () => {
    d1.insert("HouseholdMember", { id: id("a", "unlinked-child"), family_id: fam("a"), name: "Name-only fixture child" });
    const beforeB = rowsOf("b");
    const result = await deleteD1MemberAccount(uid("a", "child"), deps());
    expect(result).toMatchObject({ mode: "account", deleted: true });
    expect(d1.count("HouseholdMember", "id = ?", id("a", "member"))).toBe(0);
    expect(d1.count("HouseholdMemberLegacyMapping", "family_id = ?", fam("a"))).toBe(0);
    expect(d1.count("HouseholdMemberAccountLink", "family_id = ?", fam("a"))).toBe(0);
    expect(d1.get('SELECT subject_member_id, subject_member_erased FROM "Activity" WHERE id = ?', id("a", "act")))
      .toEqual({ subject_member_id: null, subject_member_erased: 1 });
    expect(d1.count("HouseholdMember", "id = ?", id("a", "unlinked-child"))).toBe(1);
    expect(rowsOf("b")).toEqual(beforeB);
    const again = await deleteD1MemberAccount(uid("a", "child"), deps()).then((r) => r, (error: unknown) => error);
    expect(JSON.stringify(again)).not.toContain('"deleted":true');
  });

  it("a child deleting their account removes what was only theirs and keeps the household", async () => {
    await deleteD1MemberAccount(uid("a", "child"), deps());
    expect(d1.count("User", "id = ?", uid("a", "child"))).toBe(0);
    expect(d1.count("AppFeedback", "user_id = ?", uid("a", "child"))).toBe(0);
    expect(d1.count("AppFeedback", "id = ?", id("a", "feedback-parent"))).toBe(1);
    expect(d1.count("Chore", "id = ?", id("a", "chore-parent"))).toBe(1);
    expect(d1.count("Family", "id = ?", fam("a"))).toBe(1);
    expect(revoked).toEqual([]);
  });

  it("household removal archives the profile and detaches links before clearing account membership", async () => {
    const beforeB = rowsOf("b");
    d1.run('UPDATE "Chore" SET status = ? WHERE id = ?', "verified", id("a", "chore"));
    await removeD1HouseholdMember({ actorId: uid("a", "parent"), familyId: fam("a"), targetId: uid("a", "child") }, deps());
    expect(d1.get('SELECT archived_at, revision, family_id, erasure_user_id FROM "HouseholdMember" WHERE id = ?', id("a", "member")))
      .toEqual({ archived_at: Date.parse("2026-10-10T12:00:00Z"), revision: 1, family_id: fam("a"), erasure_user_id: uid("a", "child") });
    expect(d1.count("HouseholdMemberLegacyMapping", "family_id = ?", fam("a"))).toBe(0);
    expect(d1.count("HouseholdMemberAccountLink", "family_id = ?", fam("a"))).toBe(0);
    expect(d1.get('SELECT family_id, token_version FROM "User" WHERE id = ?', uid("a", "child"))).toEqual({ family_id: null, token_version: 1 });
    expect(d1.get('SELECT status FROM "Chore" WHERE id = ?', id("a", "chore"))).toEqual({ status: "verified" });
    expect(rowsOf("b")).toEqual(beforeB);

    // A later account deletion erases the detached identifying profile.
    await deleteD1MemberAccount(uid("a", "child"), deps());
    expect(d1.count("HouseholdMember", "id = ?", id("a", "member"))).toBe(0);
    expect(d1.count("HouseholdMember", "id = ?", id("b", "member"))).toBe(1);
  });

  it.each(["erase", "remove"] as const)("refuses contradictory identities before any %s effects", async (action) => {
    d1.insert("HouseholdMember", { id: id("a", "conflicting-member"), family_id: fam("a"), name: "Different fixture person" });
    d1.run('UPDATE "HouseholdMemberAccountLink" SET member_id = ? WHERE member_id = ?', id("a", "conflicting-member"), id("a", "member"));
    const before = rowsOf("a");
    const run = action === "erase"
      ? deleteD1MemberAccount(uid("a", "child"), deps())
      : removeD1HouseholdMember({ actorId: uid("a", "parent"), familyId: fam("a"), targetId: uid("a", "child") }, deps());
    await expect(run).rejects.toMatchObject({ code: "IDENTITY_CONFLICT", status: 409 });
    expect(rowsOf("a")).toEqual(before);
    expect(revoked).toEqual([]);
  });

  it.each([
    ["erase", "mapping"], ["erase", "link"], ["remove", "mapping"], ["remove", "link"],
  ] as const)("refuses %s when another account holds the selected profile %s", async (action, relation) => {
    if (relation === "mapping") d1.run('UPDATE "HouseholdMemberLegacyMapping" SET user_id = ? WHERE member_id = ?', uid("a", "teen"), id("a", "member"));
    else d1.run('UPDATE "HouseholdMemberAccountLink" SET user_id = ? WHERE member_id = ?', uid("a", "teen"), id("a", "member"));
    const before = rowsOf("a");
    const run = action === "erase"
      ? deleteD1MemberAccount(uid("a", "child"), deps())
      : removeD1HouseholdMember({ actorId: uid("a", "parent"), familyId: fam("a"), targetId: uid("a", "child") }, deps());
    await expect(run).rejects.toMatchObject({ code: "IDENTITY_CONFLICT", status: 409 });
    expect(rowsOf("a")).toEqual(before);
    expect(revoked).toEqual([]);
  });
});
