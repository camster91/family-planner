/**
 * Dormant household profile routes on D1 (#480; ported from the PostgreSQL
 * route.integration.test.ts, retire-postgres step 3).
 *
 * Real route handlers, real signed sessions checked against the D1 User row
 * and the real D1 migrations. The library-level twin
 * (scripts/cloudflare/fixtures/household-profiles.ts) covers concurrent
 * creates, receipt-failure rollback and routine invalidation in workerd; this
 * suite covers the HTTP contract.
 *
 * D1 difference: sessions are verified against the D1 User row, so a parent
 * demoted to teen is refused by the route's parent check (403) before the
 * profile command's own PROFILE_FORBIDDEN check runs.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { toProfileDto } from "@/lib/household-profile-http";
import { GET, POST as createProfile } from "../route";
import { PATCH } from "../[id]/route";
import { POST as archiveProfile } from "../[id]/archive/route";

const A = "fx_profile_http_a";
const B = "fx_profile_http_b";
const P = "fx_profile_http_parent_a";
const T = "fx_profile_http_teen_a";
const BP = "fx_profile_http_parent_b";
const PROFILE_A = `${A}-profile`;
const ARCHIVED_A = `${A}-archived`;
const MAPPED_A = `${A}-mapped`;
const LINKED_A = `${A}-linked`;
const ERASED_A = `${A}-erased`;
const PROFILE_B = `${B}-profile`;
const CREATE_KEY = "profile-http-create-0001";
const EDIT_KEY = "profile-http-edit-0001";
const ARCHIVE_KEY = "profile-http-archive-01";

describe("household profile HTTP routes on D1", () => {
  const d1 = useD1();
  const initialSetup = process.env.HOUSEHOLD_PROFILE_SETUP_ENABLED;

  const req = (as: string, method: string, body?: unknown, key?: string) =>
    routeRequest("/api/family/profiles", {
      as,
      method,
      body,
      headers: key ? { "Idempotency-Key": key } : undefined,
    });

  beforeAll(() => {
    process.env.HOUSEHOLD_PROFILE_SETUP_ENABLED = "1";
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterAll(() => {
    if (initialSetup === undefined) delete process.env.HOUSEHOLD_PROFILE_SETUP_ENABLED;
    else process.env.HOUSEHOLD_PROFILE_SETUP_ENABLED = initialSetup;
  });

  beforeEach(() => {
    d1.seed.household({ id: A, members: [{ id: P, role: "parent" }, { id: T, role: "teen" }] });
    d1.seed.household({ id: B, members: [{ id: BP, role: "parent" }] });
  });

  const sideEffectCounts = () => [
    d1.count("User"),
    d1.count("HouseholdMemberAccountLink"),
    d1.count("HouseholdMemberLegacyMapping"),
    d1.count("FamilyInvite", "family_id = ?", A),
  ];

  it("reads only unlinked profiles from the current family and fails closed on a malformed role", async () => {
    d1.insert("HouseholdMember", [
      { id: PROFILE_A, family_id: A, name: "Toddler", role: "child", age: 3 },
      { id: ARCHIVED_A, family_id: A, name: "Archived", role: "teen", age: 15, archived_at: new Date("2026-01-02T00:00:00Z"), revision: 2 },
      { id: MAPPED_A, family_id: A, name: "Mapped", role: "child", age: 6 },
      { id: LINKED_A, family_id: A, name: "Linked", role: "child", age: 7 },
      { id: ERASED_A, family_id: A, name: "Erased", role: "child", age: 8, archived_at: new Date("2026-01-03T00:00:00Z"), erasure_user_id: P },
      { id: PROFILE_B, family_id: B, name: "Foreign", role: "child", age: 9 },
    ]);
    d1.insert("HouseholdMemberLegacyMapping", { member_id: MAPPED_A, user_id: T, family_id: A });
    d1.insert("HouseholdMemberAccountLink", { member_id: LINKED_A, user_id: P, family_id: A, verified_at: new Date() });

    const response = await json(await GET(req(P, "GET")));
    expect(response.status).toBe(200);
    expect(response.body.profiles).toEqual([
      expect.objectContaining({ id: PROFILE_A, name: "Toddler", role: "child" }),
      expect.objectContaining({ id: ARCHIVED_A, name: "Archived", archived_at: "2026-01-02T00:00:00.000Z" }),
    ]);
    expect(JSON.stringify(response.body)).not.toContain("Foreign");
    expect(JSON.stringify(response.body)).not.toContain("email");

    // The D1 CHECK rejects malformed roles before they can be stored.
    expect(() => d1.insert("HouseholdMember", { id: `${A}-malformed`, family_id: A, name: "Malformed", role: "owner", age: null })).toThrow();
    // The DTO remains fail-closed for legacy/imported data outside that CHECK.
    expect(toProfileDto({ ...response.body.profiles[0], role: "owner" })).toBeNull();

    // The other household sees only its own.
    const theirs = await json(await GET(req(BP, "GET")));
    expect(theirs.body.profiles.map((p: { id: string }) => p.id)).toEqual([PROFILE_B]);
  });

  it("creates, replays, edits and archives atomically without account or link side effects", async () => {
    const before = sideEffectCounts();
    const created = await createProfile(req(P, "POST", { name: "Baby", role: "child", age: 2 }, CREATE_KEY));
    expect(created.status).toBe(201);
    const createdBody = (await json(created)).body;
    const profileId = createdBody.profile.id as string;
    expect(createdBody.profile).toMatchObject({ family_id: A, name: "Baby", role: "child", age: 2, revision: 0 });

    const replay = await createProfile(req(P, "POST", { name: "Baby", role: "child", age: 2 }, CREATE_KEY));
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body.profile.id).toBe(profileId);
    expect(d1.count("HouseholdMember", "family_id = ?", A)).toBe(1);

    const changedPayload = await createProfile(req(P, "POST", { name: "Different", role: "child", age: 2 }, CREATE_KEY));
    expect(changedPayload.status).toBe(422);
    expect((await json(changedPayload)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");

    const edited = await PATCH(req(P, "PATCH", { name: "Older Baby", role: "child", age: 3, revision: 0 }, EDIT_KEY), params({ id: profileId }));
    expect(edited.status).toBe(200);
    expect((await json(edited)).body.profile).toMatchObject({ id: profileId, name: "Older Baby", age: 3, revision: 1 });

    const stale = await PATCH(req(P, "PATCH", { name: "Stale", revision: 0 }, "profile-http-stale-01"), params({ id: profileId }));
    expect(stale.status).toBe(409);
    expect((await json(stale)).body.error.code).toBe("PROFILE_CONFLICT");

    const archived = await archiveProfile(req(P, "POST", { revision: 1 }, ARCHIVE_KEY), params({ id: profileId }));
    expect(archived.status).toBe(200);
    expect((await json(archived)).body.profile.revision).toBe(2);
    expect(d1.get<{ archived_at: number | null }>('SELECT archived_at FROM "HouseholdMember" WHERE id = ?', profileId)?.archived_at).not.toBeNull();
    expect(sideEffectCounts()).toEqual(before);
  });

  it("enforces parent current-session authority and household ownership", async () => {
    const own = await createProfile(req(P, "POST", { name: "Own child", age: 4 }, "profile-http-own-001"));
    expect(own.status).toBe(201);
    const profileId = (await json(own)).body.profile.id as string;

    const teen = await createProfile(req(T, "POST", { name: "Not allowed" }, "profile-http-teen-01"));
    expect(teen.status).toBe(403);
    expect(d1.count("HouseholdMember", "family_id = ?", A)).toBe(1);

    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "teen", P);
    const demoted = await PATCH(req(P, "PATCH", { name: "Demoted", revision: 0 }, "profile-http-demoted-01"), params({ id: profileId }));
    expect(demoted.status).toBe(403);
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', "parent", P);

    const foreignEdit = await PATCH(req(BP, "PATCH", { name: "Foreign edit", revision: 0 }, "profile-http-foreign-01"), params({ id: profileId }));
    expect(foreignEdit.status).toBe(404);
    expect((await json(foreignEdit)).body.error.code).toBe("PROFILE_NOT_FOUND");
    const foreignArchive = await archiveProfile(req(BP, "POST", { revision: 0 }, "profile-http-foreign-02"), params({ id: profileId }));
    expect(foreignArchive.status).toBe(404);
    expect(d1.get<{ name: string; archived_at: number | null }>('SELECT name, archived_at FROM "HouseholdMember" WHERE id = ?', profileId)).toEqual({
      name: "Own child",
      archived_at: null,
    });
  });
});
