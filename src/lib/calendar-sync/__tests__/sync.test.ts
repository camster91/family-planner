// Two-way sync semantics (#264) against an in-memory provider and the
// two-household fake database: pull, push, deletes both ways, conflicts,
// 410 resync, 429, token refresh, idempotency and household isolation.

jest.mock("@/lib/rate-limit-db", () => {
  const windows = new Map<string, number>();
  return {
    __reset: () => windows.clear(),
    checkRateLimit: async (key: string, max: number, windowMs: number) => {
      const used = windows.get(key) ?? 0;
      if (used >= max) return { allowed: false, remaining: 0, retryAfterMs: windowMs };
      windows.set(key, used + 1);
      return { allowed: true, remaining: max - used - 1, retryAfterMs: 0 };
    },
  };
});

import {
  db,
  fakePrisma,
  FAMILY_A,
  FAMILY_B,
  FOREIGN,
} from "@/__tests__/helpers/two-household";
import {
  CURSOR_MAX_AGE_MS,
  cursorIssuedAt,
  packCursor,
  usableCursor,
  type EngineDeps,
} from "../sync";
import { decryptToken, encryptToken, tokenAad } from "../token-crypto";
import { ProviderHttpError } from "../http";
import { fieldsHash, instantToLocalDate, localDateToInstant } from "../mapping";
import {
  clearSyncEnv,
  FakeOAuth,
  FakeProvider,
  rateLimited,
  setSyncEnv,
  TEST_CONFIG,
} from "./fakes";

const NOW = new Date();
const HOUR = 3600000;
const inDays = (d: number) => new Date(NOW.getTime() + d * 86400000);

let provider: FakeProvider;
let oauth: FakeOAuth;
let deps: EngineDeps;

function seedConnection(
  id: string,
  familyId: string,
  userId: string,
  extra: Record<string, unknown> = {},
) {
  db.rows("calendarConnection").push({
    id,
    family_id: familyId,
    user_id: userId,
    provider: "google",
    calendar_id: "primary",
    calendar_name: "Home",
    access_token_enc: encryptToken("ACCESS-OK", tokenAad.access(familyId)),
    refresh_token_enc: encryptToken("REFRESH-OK", tokenAad.refresh(familyId)),
    token_expires_at: new Date(NOW.getTime() + HOUR),
    sync_cursor: null,
    push_mode: "linked",
    status: "pending",
    last_synced_at: null,
    last_error: null,
    conflicts_count: 0,
    last_conflict_at: null,
    generation: 0,
    created_at: NOW,
    updated_at: NOW,
    ...extra,
  });
}

const conn = (id = "conn-a") => db.find("calendarConnection", id)!;
const links = (id = "conn-a") =>
  db.rows("calendarEventLink").filter((l) => l.connection_id === id);
const imported = (id = "conn-a") =>
  db.rows("event").filter((e) => e.source_connection_id === id);

beforeAll(() => setSyncEnv());
afterAll(() => clearSyncEnv());

beforeEach(() => {
  db.reset();
  require("@/lib/rate-limit-db").__reset();
  provider = new FakeProvider();
  oauth = new FakeOAuth();
  deps = {
    db: fakePrisma,
    now: NOW,
    adapterFor: () => provider,
    oauthFor: () => oauth,
    configFor: () => TEST_CONFIG,
  };
  seedConnection("conn-a", FAMILY_A, "parent-a");
  seedConnection("conn-b", FAMILY_B, "parent-b");
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe("pull", () => {
  it("cursor helpers: old-format, future and expired cursors force a full listing", () => {
    expect(usableCursor(null, NOW)).toBeNull();
    expect(usableCursor("legacy-token", NOW)).toBeNull();
    expect(usableCursor(packCursor("tok.with.dots", NOW), NOW)).toBe("tok.with.dots");
    expect(usableCursor(packCursor("t", NOW), new Date(NOW.getTime() + CURSOR_MAX_AGE_MS + 1))).toBeNull();
    expect(usableCursor(packCursor("t", new Date(NOW.getTime() + 60000)), NOW)).toBeNull();
    expect(packCursor(null, NOW)).toBeNull();
    expect(cursorIssuedAt(packCursor("t", NOW))).toEqual(NOW);
    expect(cursorIssuedAt("legacy-token")).toBeNull();
  });
});
