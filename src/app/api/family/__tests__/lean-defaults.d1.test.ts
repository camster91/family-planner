/**
 * New households start simple (O-38) on D1 (ported from the PostgreSQL
 * lean-defaults.integration.test.ts, retire-postgres step 3).
 *
 *   * POST /api/family stores an explicit blob with only the six sections on;
 *   * a row inserted without `features` gets the same blob from the D1 column
 *     default (database/cloudflare/0001_identity.sql);
 *   * existing households whose stored blob is `{}`, partial or the old column
 *     default keep every section that was on by default before O-38, through
 *     GET /api/family/features and after a parent's PATCH.
 */
import { json, routeRequest, sessionToken, useD1 } from "@/__tests__/helpers/d1-harness";

// The features route reads the session through next/headers (getServerActor).
let sessionAs = "";
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "session_token" && sessionAs ? { value: sessionToken(sessionAs) } : undefined),
  }),
  headers: async () => new Headers(),
}));

import { defaultFeatures, effectiveFeatures, normalizeFeatures } from "@/lib/features";
import { POST as CREATE_FAMILY } from "../route";
import { GET as GET_FEATURES, PATCH as PATCH_FEATURES } from "../features/route";

const LEAN_ON = ["calendar", "chores", "emergency", "family", "lists", "meals"];
const FORMERLY_ON = ["notes", "anniversaries", "rewards", "budget", "projects", "messages", "analytics"];
const OLD_COLUMN_DEFAULT = {
  chores: true, calendar: true, lists: true, family: true, meals: true, notes: true, anniversaries: true,
  rewards: true, budget: true, projects: true, messages: true, analytics: true, wishlist: false, emergency: true,
  locations: false, pickups: false, allowance: false, travel: false, handoff: false, "sick-days": false,
  gamification: false, inventory: false,
};

const onKeys = (f: Record<string, unknown>) =>
  Object.entries(f)
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .sort();

describe("lean feature defaults on D1 (O-38)", () => {
  const d1 = useD1();

  const storedFeatures = (familyId: string) =>
    JSON.parse(d1.get<{ features: string }>('SELECT features FROM "Family" WHERE id = ?', familyId)!.features) as Record<string, boolean>;

  function household(id: string, features: unknown) {
    d1.run('INSERT INTO "Family" (id, name, invite_code, features) VALUES (?, ?, ?, ?)', id, id, id, JSON.stringify(features));
    d1.seed.user({ id: `${id}-parent`, role: "parent", family_id: id });
    sessionAs = `${id}-parent`;
  }

  async function getFeatures(): Promise<Record<string, boolean>> {
    const res = await json(await GET_FEATURES(routeRequest("/api/family/features", { as: sessionAs })));
    expect(res.status).toBe(200);
    return res.body.features;
  }

  const patch = (features: Record<string, boolean>) =>
    PATCH_FEATURES(routeRequest("/api/family/features", { as: sessionAs, method: "PATCH", body: { features } }));

  beforeAll(() => {
    for (const level of ["log", "info", "warn", "error"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
  });

  it("POST /api/family stores only the six sections on", async () => {
    d1.seed.user({ id: "lean-new", role: "parent", family_id: null });
    sessionAs = "lean-new";
    const res = await CREATE_FAMILY(
      routeRequest("/api/family", { as: "lean-new", body: { name: "Lean brand new" }, headers: { "x-forwarded-for": "203.0.113.77" } }),
    );
    expect(res.status).toBe(200);
    const familyId = d1.get<{ family_id: string }>('SELECT family_id FROM "User" WHERE id = ?', "lean-new")!.family_id;
    expect(familyId).toBeTruthy();
    const stored = storedFeatures(familyId);
    expect(stored).toEqual(defaultFeatures());
    expect(onKeys(stored)).toEqual(LEAN_ON);
    expect(onKeys(effectiveFeatures(normalizeFeatures(await getFeatures())))).toEqual(LEAN_ON);
  });

  it("a row inserted without features gets the lean blob from the column default", () => {
    d1.run('INSERT INTO "Family" (id, name, invite_code) VALUES (?, ?, ?)', "lean-coldefault", "lean-coldefault", "lean-coldefault");
    // The 0001 column default predates the `assistant` key; migration 0028
    // adds "assistant":false to it, as Postgres' default stores.
    const stored = storedFeatures("lean-coldefault");
    expect(stored.assistant).toBe(false);
    expect(onKeys(stored)).toEqual(LEAN_ON);
    expect(stored).toEqual(defaultFeatures());
  });

  it.each([
    ["empty", {}],
    ["fixture (#248 stamp)", { gamification: true }],
    ["partial", { meals: true, budget: false }],
    ["old column default", OLD_COLUMN_DEFAULT],
  ])("an existing household with a %s blob keeps its sections", async (label, blob) => {
    household(`lean-old-${label.split(" ")[0]}`, blob);
    const read = await getFeatures();
    expect(read).toEqual({ ...normalizeFeatures({}), ...(blob as object) });
    for (const key of FORMERLY_ON) {
      if ((blob as Record<string, unknown>)[key] === false) continue;
      expect(read[key]).toBe(true);
    }
  });

  it("a parent toggle on an existing {} household writes the old sections out as on", async () => {
    household("lean-toggle", {});
    expect((await patch({ wishlist: true })).status).toBe(200);
    const stored = storedFeatures("lean-toggle");
    for (const key of FORMERLY_ON) expect(stored[key]).toBe(true);
    expect(stored.gamification).toBe(true);
    expect(stored.wishlist).toBe(true);
  });

  it("Turn on more: a bulk PATCH turns on Rewards with Points & streaks for a new household", async () => {
    household("lean-rewards", defaultFeatures());
    expect((await patch({ gamification: true, rewards: true })).status).toBe(200);
    const effective = effectiveFeatures(normalizeFeatures(storedFeatures("lean-rewards")));
    expect(onKeys(effective)).toEqual([...LEAN_ON, "gamification", "rewards"].sort());
  });

  it.each(["teen", "child"] as const)("a %s cannot turn sections on", async (role) => {
    household(`lean-kid-${role}`, {});
    d1.seed.user({ id: `lean-kid-${role}-${role}`, role, family_id: `lean-kid-${role}` });
    sessionAs = `lean-kid-${role}-${role}`;
    const res = await patch({ budget: true });
    expect(res.status).toBe(403);
    expect(storedFeatures(`lean-kid-${role}`)).toEqual({});
  });

  it("keeps each household's flags to itself", async () => {
    household("lean-mine", defaultFeatures());
    household("lean-theirs", defaultFeatures());
    sessionAs = "lean-mine-parent";
    expect((await patch({ wishlist: true })).status).toBe(200);
    expect(storedFeatures("lean-mine").wishlist).toBe(true);
    expect(storedFeatures("lean-theirs").wishlist).toBe(false);
    sessionAs = "lean-theirs-parent";
    expect((await getFeatures()).wishlist).toBe(false);
  });
});
