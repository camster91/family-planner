// Two-household + parent-only isolation for the family settings/membership API
// (#102), on the D1 harness: family, features, ai-settings, feed-token,
// invites, invites/[id], members and travel. lookup has its own test; join and
// invites/preview are token/code-keyed and covered by membership.d1.test.ts.

// features and travel read the session through next/headers (getServerActor).
let mockSessionAs: string | null = null;
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "session_token" && mockSessionAs
        ? { value: require("@/__tests__/helpers/d1-harness").sessionToken(mockSessionAs) }
        : undefined,
  }),
  headers: async () => new Headers(),
}));
jest.mock("@/lib/mail", () => ({
  sendMail: jest.fn(async () => undefined),
  familyInviteEmail: () => ({ subject: "s", html: "h", text: "t" }),
  isMailConfigured: () => true,
}));

import { json, params, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as family from "../route";
import * as features from "../features/route";
import * as aiSettings from "../ai-settings/route";
import * as feedToken from "../feed-token/route";
import * as invites from "../invites/route";
import { DELETE as revokeInvite } from "../invites/[id]/route";
import { GET as members } from "../members/route";
import * as travel from "../travel/route";

describe("family settings — two households", () => {
  const d1 = useD1();

  beforeEach(() => {
    mockSessionAs = null;
    const away = { travel_mode_active: true, travel_start_date: new Date("2026-10-01T00:00:00Z"), travel_end_date: new Date("2026-10-09T00:00:00Z") };
    d1.seed.household({
      id: "family-A",
      features: { travel: true },
      ...away,
      travel_destination: "Lisbon",
      members: [{ id: "parent-a", role: "parent" }, { id: "teen-a", role: "teen" }],
    });
    d1.seed.household({ id: "family-B", features: { travel: true }, ...away, travel_destination: "FOREIGN city", members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("FamilyInvite", {
      id: "invite-a", family_id: "family-A", email: "invitee@example.test", role: "child", token_hash: "hash-invite-a",
      expires_at: new Date(Date.now() + 86_400_000), created_by: "parent-a",
    });
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const before = snapshotRows(d1);
    const r = (path: string, method = "GET", body?: unknown) => routeRequest(path, { method, body });
    const statuses = [
      (await family.GET(r("/api/family"))).status,
      (await family.POST(r("/api/family", "POST", { name: "x" }))).status,
      (await family.PATCH(r("/api/family", "PATCH", { familyId: "family-A", name: "x" }))).status,
      (await family.DELETE(r("/api/family", "DELETE", { familyId: "family-A" }))).status,
      (await aiSettings.GET(r("/api/family/ai-settings"))).status,
      (await aiSettings.POST(r("/api/family/ai-settings", "POST", { clear: true }))).status,
      (await feedToken.GET(r("/api/family/feed-token"))).status,
      (await feedToken.POST(r("/api/family/feed-token", "POST", {}))).status,
      (await invites.GET(r("/api/family/invites"))).status,
      (await invites.POST(r("/api/family/invites", "POST", { email: "x@y.test", role: "child" }))).status,
      (await revokeInvite(r("/api/family/invites/invite-a", "DELETE"), params({ id: "invite-a" }))).status,
      (await features.GET(r("/api/family/features"))).status,
      (await features.PATCH(r("/api/family/features", "PATCH", { key: "meals", enabled: false }))).status,
      (await members(r("/api/family/members"))).status,
      (await travel.GET(r("/api/family/travel"))).status,
      (await travel.PATCH(r("/api/family/travel", "PATCH", { travel_mode_active: false }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("kids never see travel plans (parent-only)", async () => {
    mockSessionAs = "teen-a";
    const res = await json(await travel.GET(routeRequest("/api/family/travel", { as: "teen-a" })));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Parents only" });
    expect(JSON.stringify(res.body)).not.toContain("Lisbon");
    // Control: the household's parent does see it, and never the other household's.
    mockSessionAs = "parent-a";
    const parent = await json(await travel.GET(routeRequest("/api/family/travel", { as: "parent-a" })));
    expect(parent.status).toBe(200);
    expect(JSON.stringify(parent.body)).toContain("Lisbon");
    expect(JSON.stringify(parent.body)).not.toContain("FOREIGN");
  });
});
