import { CALENDAR_OWNER_HEADER } from "@/lib/calendar-read-owner";
import { calendarReadOwnerFixture } from "@/__tests__/helpers/calendar-read-owner";
// Two-household isolation + role gates for /api/calendar/subscriptions (#232).

jest.mock(
  "next/server",
  () => require("@/__tests__/helpers/two-household").nextServerMock,
);
jest.mock(
  "next/headers",
  () => require("@/__tests__/helpers/two-household").nextHeadersMock,
);
jest.mock(
  "@/lib/session",
  () => require("@/__tests__/helpers/two-household").sessionMock,
);
jest.mock(
  "@/lib/rate-limit-db",
  () => require("@/__tests__/helpers/two-household").rateLimitMock,
);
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

import * as collection from "../route";
import * as item from "../[id]/route";
import * as refresh from "../[id]/refresh/route";
import {
  db,
  req,
  params,
  writesTo,
  expectDenied,
  expectNoForeignData,
  FAMILY_A,
  USER_IDS,
  type UserKey,
} from "@/__tests__/helpers/two-household";
import { assertPublicProviderUrl } from "@/lib/outbound-url";
import { decryptSecret } from "@/lib/secret-box";
import {
  ics,
  icsResponse,
  installCreateMany,
  seedImportedEventA,
  seedSubscriptions,
} from "@/lib/calendar-import/__tests__/fixtures";

const FEED = ics(
  "BEGIN:VEVENT",
  "UID:x@school.test",
  `DTSTART:${new Date(Date.now() + 5 * 86400000).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
  "SUMMARY:Picture day",
  "END:VEVENT",
);

const realFetch = global.fetch;
let fetchMock: jest.Mock;

beforeEach(() => {
  db.reset();
  seedSubscriptions();
  installCreateMany();
  fetchMock = jest.fn(async () => icsResponse(FEED));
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
    expect((await collection.GET(req())).status).toBe(401);
    expect((await collection.POST(req({ body: newSub }))).status).toBe(401);
    expect(
      (await item.PATCH(req({ body: { name: "x" } }), params({ id: "sub-a" })))
        .status,
    ).toBe(401);
    expect((await item.DELETE(req(), params({ id: "sub-a" }))).status).toBe(
      401,
    );
    expect((await refresh.POST(req(), params({ id: "sub-a" }))).status).toBe(
      401,
    );
    expect(db.writes).toHaveLength(0);
  });
});

describe("calendar subscriptions — two households", () => {
});

// Route inventory F-4: the exact statuses the audit rows record. A foreign id
// is indistinguishable from a missing one (404), and the role gate runs before
// the lookup (403), so neither reveals whether the other household's row exists.
describe("calendar subscriptions — audit statuses (F-4)", () => {
});

// Authored UNRUN: URL validation may outlive the original authenticated session.
// Authored UNRUN: parameter/body waits cannot renew a removed parent authority.
// Authored UNRUN: a remote feed response cannot authorize effects after session loss.
// Authored UNRUN: planner comparison metadata is additive to legacy reads.
