// Calendar sync health: thresholds, the owner's aggregate (counts only) and
// the failure-transition log line (no ids, names or content).
import {
  connectionHealth,
  FAILING_AFTER_FAILURES,
  FAILING_AFTER_MS,
  logHealthTransition,
  STALE_AFTER_MS,
  summarizeSyncHealth,
  type HealthRow,
} from "../health";

const NOW = new Date("2026-12-07T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;

function row(extra: Partial<HealthRow> = {}): HealthRow {
  return {
    provider: "google",
    status: "ok",
    calendar_id: "primary",
    failure_count: 0,
    last_success_at: ago(HOUR),
    last_synced_at: ago(HOUR),
    created_at: ago(30 * 24 * HOUR),
    last_error_code: null,
    ...extra,
  };
}

describe("connectionHealth", () => {
  it("needs a reconnect as soon as access is revoked", () => {
    expect(connectionHealth(row({ status: "reauth_required", failure_count: 1 }), NOW)).toBe("needs_reconnect");
  });

  it("is setup (not a failure) until a calendar is chosen", () => {
    expect(connectionHealth(row({ status: "pending", calendar_id: null }), NOW)).toBe("setup");
    expect(connectionHealth(row({ status: "pending", has_calendar: false, calendar_id: undefined }), NOW)).toBe("setup");
  });

  it("tolerates a couple of transient errors, then reports failing", () => {
    for (let n = 1; n < FAILING_AFTER_FAILURES; n++)
      expect(connectionHealth(row({ status: "error", failure_count: n }), NOW)).toBe("ok");
    expect(connectionHealth(row({ status: "error", failure_count: FAILING_AFTER_FAILURES }), NOW)).toBe("failing");
  });

  it("reports failing on one error after a day without a successful sync", () => {
    expect(connectionHealth(row({ status: "error", failure_count: 1, last_success_at: ago(FAILING_AFTER_MS) }), NOW)).toBe("failing");
    expect(connectionHealth(row({ status: "error", failure_count: 1, last_success_at: null, created_at: ago(FAILING_AFTER_MS) }), NOW)).toBe("failing");
  });

  it("reports stale after a week without success, else ok", () => {
    expect(connectionHealth(row({ last_success_at: ago(STALE_AFTER_MS - HOUR) }), NOW)).toBe("ok");
    expect(connectionHealth(row({ last_success_at: ago(STALE_AFTER_MS) }), NOW)).toBe("stale");
    // Pending (a calendar was just chosen) is never stale.
    expect(connectionHealth(row({ status: "pending", last_success_at: ago(STALE_AFTER_MS * 2) }), NOW)).toBe("ok");
  });

  it("accepts D1 epoch-ms numbers and ISO strings", () => {
    expect(connectionHealth(row({ last_success_at: ago(STALE_AFTER_MS).getTime() }), NOW)).toBe("stale");
    expect(connectionHealth(row({ last_success_at: ago(HOUR).toISOString() }), NOW.getTime())).toBe("ok");
  });
});

describe("summarizeSyncHealth", () => {
  it("returns counts by provider, status and health, the oldest success age and error codes", () => {
    const report = summarizeSyncHealth(
      [
        row(),
        row({ provider: "microsoft", status: "reauth_required", failure_count: 1, last_error_code: "reauth", last_success_at: ago(2 * HOUR) }),
        row({ status: "error", failure_count: 4, last_error_code: "network" }),
        row({ provider: "icloud", status: "pending", calendar_id: null, last_success_at: null, created_at: ago(400 * HOUR) }),
        row({ status: "error", failure_count: 1, last_error_code: "<script>" }),
      ],
      NOW,
    );
    expect(report.total).toBe(5);
    expect(report.by_health).toEqual({ ok: 2, setup: 1, needs_reconnect: 1, failing: 1, stale: 0 });
    expect(report.by_provider.google).toEqual({
      total: 3,
      status: { ok: 1, error: 2 },
      health: { ok: 2, setup: 0, needs_reconnect: 0, failing: 1, stale: 0 },
    });
    expect(report.by_provider.microsoft.status).toEqual({ reauth_required: 1 });
    expect(report.error_codes).toEqual({ reauth: 1, network: 1, unknown: 1 });
    // The unchosen iCloud calendar does not count toward the oldest success.
    expect(report.oldest_last_success_age_seconds).toBe(7200);
    expect(report.thresholds).toEqual({ failing_after_failures: 3, failing_after_hours: 24, stale_after_days: 7 });
  });

  it("is empty-safe", () => {
    const report = summarizeSyncHealth([], NOW);
    expect(report.total).toBe(0);
    expect(report.oldest_last_success_age_seconds).toBeNull();
    expect(report.error_codes).toEqual({});
  });
});

describe("logHealthTransition", () => {
  let warn: jest.SpyInstance;
  let info: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    info = jest.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("writes one line on the change into a failure, with provider, health and code only", () => {
    logHealthTransition("google", "ok", "failing", { status: "error", code: "network", failures: 3 });
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("calendar_sync.unhealthy");
    expect(line).toContain('"provider":"google"');
    expect(line).toContain('"health":"failing"');
    expect(line).toContain('"code":"network"');
    expect(line).not.toMatch(/conn|family|user|@/i);
  });

  it("stays quiet while the state does not change, and notes a recovery", () => {
    logHealthTransition("google", "failing", "failing", { status: "error", code: "network", failures: 4 });
    logHealthTransition("google", "ok", "ok", { status: "ok", code: null, failures: 0 });
    expect(warn).not.toHaveBeenCalled();
    logHealthTransition("google", "failing", "ok", { status: "ok", code: null, failures: 0 });
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toContain("calendar_sync.recovered");
  });
});
