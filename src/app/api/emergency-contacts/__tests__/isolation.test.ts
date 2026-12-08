// Two-household isolation for /api/emergency-contacts (#102). Read access for
// kids is deliberate (src/lib/kid-access.ts): a child home alone must be able
// to find contacts and medical details.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as contacts from "../route";
import * as contact from "../[id]/route";
import { db, req, params, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

const newContact = { person_name: "Gran", relationship: "parent" };

describe("emergency contacts — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await contacts.GET(req())).status).toBe(401);
    expect((await contacts.POST(req({ body: newContact }))).status).toBe(401);
    expect((await contact.PATCH(req({ body: { notes: "x" } }), params({ id: "contact-a" }))).status).toBe(401);
    expect((await contact.DELETE(req(), params({ id: "contact-a" }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});
