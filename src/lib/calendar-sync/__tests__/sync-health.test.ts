// Sync health on the PostgreSQL engine: failures in a row, the last success
// time, the failure code, the one-line transition log and the reset on
// success / reconnect / calendar change. Fake provider and fake database.

jest.mock("@/lib/prisma", () => ({
  prisma: require("@/__tests__/helpers/two-household").fakePrisma,
}));
jest.mock("@/lib/rate-limit-db", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 1, retryAfterMs: 0 }),
}));

import { db, fakePrisma, FAMILY_A } from "@/__tests__/helpers/two-household";
import {
  changeCalendar,
  listConnectionCalendars,
  syncConnection,
  toConnectionDto,
  type EngineDeps,
} from "../sync";
import { commitConnection } from "../connections";
import { encryptToken, tokenAad } from "../token-crypto";
import { ProviderHttpError } from "../http";
import { clearSyncEnv, FakeOAuth, FakeProvider, setSyncEnv, TEST_CONFIG } from "./fakes";

const NOW = new Date("2026-12-07T12:00:00Z");
const HOUR = 3_600_000;
let provider: FakeProvider;
let oauth: FakeOAuth;
let deps: EngineDeps;
let warn: jest.SpyInstance;

const conn = () => db.find("calendarConnection", "conn-a")!;
const unhealthyLines = () =>
  warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("calendar_sync.unhealthy"));

beforeAll(() => setSyncEnv());
afterAll(() => clearSyncEnv());

beforeEach(() => {
  db.reset();
  provider = new FakeProvider();
  oauth = new FakeOAuth();
  deps = { db: fakePrisma, now: NOW, adapterFor: () => provider, oauthFor: () => oauth, configFor: () => TEST_CONFIG };
  db.rows("calendarConnection").push({
    id: "conn-a", family_id: FAMILY_A, user_id: "parent-a", provider: "google",
    calendar_id: "primary", calendar_name: "Home",
    access_token_enc: encryptToken("ACCESS-OK", tokenAad.access(FAMILY_A)),
    refresh_token_enc: encryptToken("REFRESH-OK", tokenAad.refresh(FAMILY_A)),
    token_expires_at: new Date(NOW.getTime() + HOUR), sync_cursor: null, push_mode: "linked",
    status: "ok", last_synced_at: new Date(NOW.getTime() - HOUR), last_error: null,
    last_success_at: new Date(NOW.getTime() - HOUR), failure_count: 0, last_error_code: null,
    conflicts_count: 0, last_conflict_at: null, generation: 0,
    created_at: new Date(NOW.getTime() - 100 * HOUR), updated_at: NOW,
  });
  warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it("counts failures in a row and logs once when the calendar starts failing", async () => {
  for (let i = 1; i <= 4; i++) {
    provider.failNext = new ProviderHttpError("network", null);
    await syncConnection("conn-a", FAMILY_A, deps);
    expect(conn()).toMatchObject({ status: "error", failure_count: i, last_error_code: "network" });
  }
  // Attempts are recorded, but the last success is untouched.
  expect(conn().last_synced_at).toEqual(NOW);
  expect(conn().last_success_at).toEqual(new Date(NOW.getTime() - HOUR));
  expect(toConnectionDto(conn(), "parent-a", NOW).health).toBe("failing");
  const lines = unhealthyLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('"health":"failing"');
  expect(lines[0]).toContain('"failures":3');
  expect(lines[0]).not.toContain("conn-a");
  expect(lines[0]).not.toContain(FAMILY_A);
  expect(lines[0]).not.toContain("parent-a");
});

it("a success records last_success_at and ends the streak", async () => {
  db.find("calendarConnection", "conn-a")!.failure_count = 5;
  db.find("calendarConnection", "conn-a")!.status = "error";
  db.find("calendarConnection", "conn-a")!.last_error_code = "network";
  await syncConnection("conn-a", FAMILY_A, deps);
  expect(conn()).toMatchObject({ status: "ok", failure_count: 0, last_error_code: null, last_success_at: NOW });
  expect(toConnectionDto(conn(), "parent-a", NOW)).toMatchObject({ health: "ok", last_success_at: NOW.toISOString() });
});

it("revoked access needs a reconnect at once, with one log line", async () => {
  oauth.grantRevoked = true;
  db.find("calendarConnection", "conn-a")!.token_expires_at = new Date(NOW.getTime() - HOUR);
  const res = await syncConnection("conn-a", FAMILY_A, deps);
  expect(res?.status).toBe("reauth_required");
  expect(conn()).toMatchObject({ status: "reauth_required", failure_count: 1, last_error_code: "reauth" });
  expect(toConnectionDto(conn(), "parent-a", NOW).health).toBe("needs_reconnect");
  expect(unhealthyLines()).toHaveLength(1);
  expect(unhealthyLines()[0]).toContain('"health":"needs_reconnect"');
});

it("listing calendars with a revoked grant marks it and logs it", async () => {
  oauth.grantRevoked = true;
  db.find("calendarConnection", "conn-a")!.token_expires_at = new Date(NOW.getTime() - HOUR);
  await expect(listConnectionCalendars("conn-a", FAMILY_A, deps)).rejects.toThrow();
  expect(conn()).toMatchObject({ status: "reauth_required", last_error_code: "reauth", failure_count: 1 });
  expect(unhealthyLines()).toHaveLength(1);
});

it("changing the calendar resets the streak", async () => {
  Object.assign(db.find("calendarConnection", "conn-a")!, { status: "error", failure_count: 3, last_error_code: "calendar_gone" });
  await changeCalendar(fakePrisma, "conn-a", FAMILY_A, { id: "other", name: "Other" });
  expect(conn()).toMatchObject({ status: "pending", failure_count: 0, last_error_code: null });
});

it("reconnecting resets the streak and keeps the last success", async () => {
  Object.assign(db.find("calendarConnection", "conn-a")!, { status: "reauth_required", failure_count: 2, last_error_code: "reauth" });
  const before = conn().last_success_at;
  const out = await commitConnection(fakePrisma, {
    familyId: FAMILY_A, userId: "parent-a", provider: "google",
    data: { access_token_enc: "x", status: "pending", last_error: null }, hasRefreshToken: true,
  });
  expect(out).toBe("updated");
  expect(conn()).toMatchObject({ status: "pending", failure_count: 0, last_error_code: null, last_success_at: before });
});
