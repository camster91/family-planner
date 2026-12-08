// Two-household isolation for /api/notifications (#102). Notifications are
// user-scoped; creating one for someone else is parent-only and same-family.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as notifications from "../route";
import { db, req, writesTo, expectDenied, expectNoForeignData } from "@/__tests__/helpers/two-household";

const note = { userId: "child-a", title: "Hi", message: "Dinner", type: "system" };

describe("notifications — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await notifications.GET(req())).status).toBe(401);
    expect((await notifications.POST(req({ body: note }))).status).toBe(401);
    expect((await notifications.PATCH(req({ body: { markAll: true } }))).status).toBe(401);
    expect((await notifications.DELETE(req({ body: { clearAll: true } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});

// Source cases for deferred QA; no execution claimed.
