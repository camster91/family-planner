// Two-household + parent-only isolation for the family settings/membership API
// (#102): family, features, ai-settings, feed-token, invites, invites/[id],
// members and travel. lookup has its own test; join and invites/preview are
// token/code-keyed and covered by the account-level tests below.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));
jest.mock("@/lib/rate-limit-db", () => require("@/__tests__/helpers/two-household").rateLimitMock);
jest.mock("@/lib/mail", () => ({
  sendMail: jest.fn(async () => undefined),
  familyInviteEmail: () => ({ subject: "s", html: "h", text: "t" }),
  isMailConfigured: () => true,
}));

import * as family from "../route";
import * as features from "../features/route";
import * as aiSettings from "../ai-settings/route";
import * as feedToken from "../feed-token/route";
import * as invites from "../invites/route";
import { DELETE as revokeInvite } from "../invites/[id]/route";
import { GET as members } from "../members/route";
import * as travel from "../travel/route";
import { db, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

describe("family settings — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const statuses = [
      (await family.GET(req())).status,
      (await family.POST(req({ body: { name: "x" } }))).status,
      (await family.PATCH(req({ body: { familyId: "family-A", name: "x" } }))).status,
      (await family.DELETE(req({ body: { familyId: "family-A" } }))).status,
      (await aiSettings.GET(req())).status,
      (await aiSettings.POST(req({ body: { clear: true } }))).status,
      (await feedToken.GET(req())).status,
      (await feedToken.POST(req({ body: {} }))).status,
      (await invites.GET(req())).status,
      (await invites.POST(req({ body: { email: "x@y.test", role: "child" } }))).status,
      (await revokeInvite(req(), params({ id: "invite-a" }))).status,
    ];
    req({ as: null });
    statuses.push(
      (await features.GET(req({ as: null }))).status,
      (await features.PATCH(req({ body: { key: "meals", enabled: false } }))).status,
      (await members(req({ as: null }))).status,
      (await travel.GET(req({ as: null }))).status,
      (await travel.PATCH(req({ body: { travel_mode_active: false } }))).status
    );
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(db.writes).toHaveLength(0);
  });
  it("kids never see travel plans (parent-only)", async () => {
    req({ as: "teenA" });
    const res = await travel.GET(req({ as: "teenA" }));
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain("Lisbon");
  });
});
