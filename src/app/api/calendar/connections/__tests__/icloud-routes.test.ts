// iCloud connect route: flag, roles, validation, verification before storing,
// sealed credentials, household isolation. The CalDAV adapter is a fake.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/prisma", () => ({ prisma: require("@/__tests__/helpers/two-household").fakePrisma }));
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

  it("lists iCloud as the only provider when only iCloud is on", async () => {
    const body = await bodyOf(await list.GET(req({ as: "parentA" })));
    expect(body.providers).toEqual([{ id: "icloud", label: "iCloud Calendar" }]);
  });

  it("keeps iCloud off the OAuth routes and other providers off this one", async () => {
    setSyncEnv();
    process.env.FAMILY_ICLOUD_CALENDAR_SYNC_READY = "1";
    expect((await start.POST(req({ as: "parentA", method: "POST" }), params({ provider: "icloud" }))).status).toBe(404);
    expect(
      (await callback.GET(req({ as: "parentA", query: { code: "c", state: "s" } }), params({ provider: "icloud" }))).status,
    ).toBe(404);
    expect((await connect("parentA", undefined, "google")).status).toBe(404);
  });
});

describe("roles", () => {
  it("401 without a session", async () => {
    expect((await connect(null)).status).toBe(401);
  });
  it.each<[UserKey]>([["teenA"], ["childA"]])("%s gets 403", async (who) => {
    expect((await connect(who)).status).toBe(403);
    expect(providerState.listCalendars).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });
});

describe("connect", () => {
  it.each([
    [{ apple_id: "not-an-email", app_password: PASSWORD }, "invalid_apple_id"],
    [{ apple_id: APPLE_ID, app_password: "too short" }, "invalid_app_password"],
    [{ apple_id: APPLE_ID }, "invalid_app_password"],
  ])("refuses %j before calling iCloud", async (body, code) => {
    const res = await connect("parentA", body);
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).code).toBe(code);
    expect(providerState.listCalendars).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it("stores nothing when Apple rejects the password", async () => {
    providerState.listCalendars.mockRejectedValueOnce(new ProviderHttpError("unauthorized", 401));
    const res = await connect("parentA");
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).code).toBe("icloud_rejected");
    expect(db.rows("calendarConnection")).toHaveLength(0);
  });

  it("answers 502 when iCloud cannot be reached", async () => {
    providerState.listCalendars.mockRejectedValueOnce(new ProviderHttpError("timeout"));
    const res = await connect("parentA");
    expect(res.status).toBe(502);
    expect((await bodyOf(res)).code).toBe("icloud_unreachable");
    expect(db.rows("calendarConnection")).toHaveLength(0);
  });

  it("verifies, then stores the credentials sealed and returns no secret", async () => {
    const res = await connect("parentA", { apple_id: " Parent@Example.TEST ", app_password: PASSWORD.toUpperCase().replace(/-/g, " ") });
    expect(res.status).toBe(201);
    const auth = providerState.listCalendars.mock.calls[0][0] as string;
    expect(auth).toBe(`Basic ${Buffer.from(`${APPLE_ID}:${PASSWORD}`).toString("base64")}`);
    const body = await bodyOf(res);
    expect(body.connection).toMatchObject({ provider: "icloud", provider_label: "iCloud Calendar", is_mine: true, calendar_id: null });
    const text = JSON.stringify(body);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(APPLE_ID);
    expect(text).not.toContain("v1:");
    const row = db.rows("calendarConnection").find((c) => c.family_id === FAMILY_A)!;
    expect(row.access_token_enc).not.toContain(PASSWORD);
    expect(row.refresh_token_enc ?? null).toBeNull();
    expect(openICloudCredentials(row.access_token_enc, FAMILY_A, "parent-a")).toEqual({ appleId: APPLE_ID, password: PASSWORD });
    // Bound to member + household: another member cannot open it.
    expect(openICloudCredentials(row.access_token_enc, FAMILY_A, "teen-a")).toBeNull();

    // Reconnecting replaces the stored password on the same row.
    const again = await connect("parentA", { apple_id: APPLE_ID, app_password: OTHER_PASSWORD });
    expect(again.status).toBe(200);
    expect(db.rows("calendarConnection").filter((c) => c.provider === "icloud")).toHaveLength(1);
    const updated = db.rows("calendarConnection").find((c) => c.provider === "icloud")!;
    expect(openICloudCredentials(updated.access_token_enc, FAMILY_A, "parent-a")?.password).toBe(OTHER_PASSWORD);
  });

  it("another household never sees the connection", async () => {
    await connect("parentA");
    const other = await bodyOf(await list.GET(req({ as: "parentB" })));
    expect(other.connections).toEqual([]);
  });
});
