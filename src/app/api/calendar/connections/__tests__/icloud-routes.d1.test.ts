// iCloud connect route on the D1 harness: flag, roles, validation,
// verification before storing, sealed credentials, household isolation. The
// CalDAV adapter is a fake.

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

import { params, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as list from "../route";
import * as credentials from "../[provider]/credentials/route";
import { clearSyncEnv } from "@/lib/calendar-sync/__tests__/fakes";
import { FAKE_APP_PASSWORD } from "@/lib/calendar-sync/__tests__/fake-caldav";

const providerState = require("@/lib/calendar-sync/providers").__state as {
  listCalendars: jest.Mock;
};

const PASSWORD = FAKE_APP_PASSWORD;
const APPLE_ID = "parent@example.test";

describe("iCloud connect route", () => {
  const d1 = useD1();

  function connect(as: string | null, body: unknown = { apple_id: APPLE_ID, app_password: PASSWORD }, provider = "icloud") {
    return credentials.POST(
      routeRequest(`/api/calendar/connections/${provider}/credentials`, { as, method: "POST", body }),
      params({ provider }),
    );
  }

  let logs: string[];
  beforeEach(() => {
    d1.seed.household({ id: "family-A", members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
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
        const before = snapshotRows(d1);
        expect((await list.GET(routeRequest("/api/calendar/connections", { as: "parent-a" }))).status).toBe(404);
        expect((await connect("parent-a")).status).toBe(404);
        expect(providerState.listCalendars).not.toHaveBeenCalled();
        expect(snapshotRows(d1)).toEqual(before);
      },
    );
  });

  describe("roles", () => {
    it("401 without a session", async () => {
      const before = snapshotRows(d1);
      expect((await connect(null)).status).toBe(401);
      expect(providerState.listCalendars).not.toHaveBeenCalled();
      expect(snapshotRows(d1)).toEqual(before);
    });
  });
});
