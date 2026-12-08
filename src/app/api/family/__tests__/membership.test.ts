// Household membership boundaries (#102): joining by emailed invite token or
// invite code, and the public invite preview. A token only ever binds its own
// household, only for the invited email, and never moves someone who already
// belongs to a family.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/rate-limit-db", () => require("@/__tests__/helpers/two-household").rateLimitMock);

import { POST as join } from "../join/route";
import { GET as preview } from "../invites/preview/route";
import { hashInviteToken } from "@/lib/family-invite";
import { db, req, writesTo } from "@/__tests__/helpers/two-household";

const TOKEN_B = "b".repeat(64);

describe("family membership — two households", () => {
  beforeEach(() => {
    db.reset();
    const invite = db.find("familyInvite", "invite-b")!;
    invite.token_hash = hashInviteToken(TOKEN_B);
    invite.email = "loner@example.test";
    invite.role = "teen";
  });

  it("join returns 401 without a session", async () => {
    expect((await join(req({ body: { token: TOKEN_B } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});
