// Account-scoped /api/users (#102): every handler acts on the session's own
// user only; there is no way to address another user by id.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);

import * as users from "../route";
import { db, req, writesTo, expectNoForeignData } from "@/__tests__/helpers/two-household";

describe("/api/users — own account only", () => {
  beforeEach(() => db.reset());

  it("returns 401 without a session", async () => {
    expect((await users.GET(req())).status).toBe(401);
    expect((await users.PATCH(req({ body: { name: "x" } }))).status).toBe(401);
    expect((await users.DELETE(req())).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
  // O-37: a teen edits their own profile from their own Settings page.
});
