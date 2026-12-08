import { POST as ownedSend } from '../send/route'
// Two-household isolation for /api/messages (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as messages from "../route";
import { db, req, writesTo, expectNoForeignData } from "@/__tests__/helpers/two-household";

describe("messages — two households", () => {
  beforeEach(() => {
    db.reset();
    // The mutation effect repeats the feature check under its membership
    // locks; keep this harness explicit rather than relying on null-family
    // legacy defaults.
    db.find("family", "family-A")!.features = { messages: true };
    db.find("family", "family-B")!.features = { messages: true };
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await messages.GET(req())).status).toBe(401);
    expect((await messages.POST(req({ body: { content: "hi" } }))).status).toBe(401);
    expect((await messages.PATCH(req({ body: { markAll: true } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});

describe('opt-in message keysets (source only)', () => {
  beforeEach(() => db.reset())
})

describe('owned message send preconditions (source only)', () => {
  beforeEach(() => { db.reset(); db.find('family', 'family-A')!.features = { messages: true } })
})

describe('original message send time (source only)', () => {
  beforeEach(() => { db.reset(); db.find('family', 'family-A')!.features = { messages: true } })
})
