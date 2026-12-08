// iCloud connect route: flag, roles, validation, verification before storing,
// sealed credentials, household isolation. The CalDAV adapter is a fake.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/rate-limit-db", () => require("@/__tests__/helpers/two-household").rateLimitMock);
jest.mock("@/lib/calendar-sync/providers", () => {
  const state: { listCalendars: jest.Mock } = {
    listCalendars: jest.fn(async () => [
      { id: "https://p42-caldav.icloud.com/1/calendars/home/", name: "Home", primary: true, canWrite: true },
    ]),
  };
  return {
    __state: state,
    adapterFor: () => ({ provider: "icloud", listCalendars: state.listCalendars }),
    oauthFor: () => {
      throw new Error("OAuth must not be used for iCloud");
    },
  };
});

import * as list from "../route";
import * as start from "../[provider]/start/route";
import * as callback from "../[provider]/callback/route";
import * as credentials from "../[provider]/credentials/route";
import { db, req, params, bodyOf, FAMILY_A, type UserKey } from "@/__tests__/helpers/two-household";
import { ProviderHttpError } from "@/lib/calendar-sync/http";
import { openICloudCredentials } from "@/lib/calendar-sync/icloud-credentials";
import { clearSyncEnv, setSyncEnv } from "@/lib/calendar-sync/__tests__/fakes";
import { FAKE_APP_PASSWORD, fakeAppPassword } from "@/lib/calendar-sync/__tests__/fake-caldav";

const providerState = require("@/lib/calendar-sync/providers").__state as {
  listCalendars: jest.Mock;
};

const PASSWORD = FAKE_APP_PASSWORD;
const OTHER_PASSWORD = fakeAppPassword(110);
const APPLE_ID = "parent@example.test";

function connect(as: UserKey | null, body: unknown = { apple_id: APPLE_ID, app_password: PASSWORD }, provider = "icloud") {
  return credentials.POST(req({ as, method: "POST", body }), params({ provider }));
}

let logs: string[];
beforeEach(() => {
  db.reset();
  // Only iCloud on: no OAuth provider configured at all.
  clearSyncEnv();
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-jwt-secret";
  process.env.FAMILY_ICLOUD_CALENDAR_SYNC_READY = "1";
  providerState.listCalendars.mockClear();
  logs = [];
  const capture = (...args: unknown[]) => {
    logs.push(JSON.stringify(args));
  };
  jest.spyOn(console, "warn").mockImplementation(capture);
  jest.spyOn(console, "error").mockImplementation(capture);
  jest.spyOn(console, "log").mockImplementation(capture);
});

afterEach(() => {
  delete process.env.FAMILY_ICLOUD_CALENDAR_SYNC_READY;
  clearSyncEnv();
  jest.restoreAllMocks();
  for (const line of logs) {
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(APPLE_ID);
  }
});

describe("flag", () => {
  it.each([["unset", undefined], ["0", "0"], ["true", "true"]])(
    "is 404 everywhere when the flag is %s",
    async (_label, value) => {
      if (value === undefined) delete process.env.FAMILY_ICLOUD_CALENDAR_SYNC_READY;
      else process.env.FAMILY_ICLOUD_CALENDAR_SYNC_READY = value;
      expect((await list.GET(req({ as: "parentA" }))).status).toBe(404);
      expect((await connect("parentA")).status).toBe(404);
      expect(providerState.listCalendars).not.toHaveBeenCalled();
      expect(db.writes).toEqual([]);
    },
  );
});

describe("roles", () => {
  it("401 without a session", async () => {
    expect((await connect(null)).status).toBe(401);
  });
});

describe("connect", () => {
});
