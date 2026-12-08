// Two-household isolation + role gates for /api/calendar/subscriptions (#232),
// on the D1 harness.

// No DNS in tests: the full guard is the shape guard here.
jest.mock("@/lib/outbound-url", () => {
  const actual = jest.requireActual("@/lib/outbound-url");
  return {
    ...actual,
    assertPublicProviderUrl: jest.fn(async (url: string) => {
      const err = actual.checkProviderUrlShape(url);
      if (err) throw new Error(err);
    }),
  };
});

// No network in tests: the pinned-DNS fetch delegates to the mocked global fetch
// (safe-fetch has its own connect-time tests in src/lib/__tests__/safe-fetch.test.ts).
jest.mock("@/lib/safe-fetch", () => {
  const actual = jest.requireActual("@/lib/safe-fetch");
  return {
    ...actual,
    safeFetch: (url: string, init?: RequestInit) => global.fetch(url, init),
  };
});

import { params, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { encryptSecret } from "@/lib/secret-box";
import * as collection from "../route";
import * as item from "../[id]/route";
import * as refresh from "../[id]/refresh/route";

const realFetch = global.fetch;
let fetchMock: jest.Mock;

describe("calendar subscriptions", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: "family-A", members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("CalendarSubscription", [
      { id: "sub-a", family_id: "family-A", name: "School", url_enc: encryptSecret("https://cal.example.com/calendar/private-SECRETA/basic.ics"), created_by: "parent-a" },
      { id: "sub-b", family_id: "family-B", name: "FOREIGN league", url_enc: encryptSecret("https://cal.example.com/calendar/private-SECRETB/basic.ics"), created_by: "parent-b" },
    ]);
    fetchMock = jest.fn(async () => {
      throw new Error("unexpected network call");
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  const newSub = {
    name: "Soccer",
    url: "webcal://cal.example.com/team/private-NEWSECRET.ics",
    color: "#16a34a",
  };

  describe("calendar subscriptions — auth and roles", () => {
    it("returns 401 to an unauthenticated caller on every handler", async () => {
      const before = snapshotRows(d1);
      const path = "/api/calendar/subscriptions";
      expect((await collection.GET(routeRequest(path))).status).toBe(401);
      expect((await collection.POST(routeRequest(path, { body: newSub }))).status).toBe(401);
      expect((await item.PATCH(routeRequest(`${path}/sub-a`, { method: "PATCH", body: { name: "x" } }), params({ id: "sub-a" }))).status).toBe(401);
      expect((await item.DELETE(routeRequest(`${path}/sub-a`, { method: "DELETE" }), params({ id: "sub-a" }))).status).toBe(401);
      expect((await refresh.POST(routeRequest(`${path}/sub-a/refresh`, { method: "POST" }), params({ id: "sub-a" }))).status).toBe(401);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(snapshotRows(d1)).toEqual(before);
    });
  });
});

// Authored UNRUN: URL validation may outlive the original authenticated session.
// Authored UNRUN: parameter/body waits cannot renew a removed parent authority.
// Authored UNRUN: a remote feed response cannot authorize effects after session loss.
// Authored UNRUN: planner comparison metadata is additive to legacy reads.
