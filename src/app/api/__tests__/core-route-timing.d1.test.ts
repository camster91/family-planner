// #417: exercise real exported handlers on the D1 harness. Timing must
// survive auth failures as well as reads/login, without recording the URL,
// request payload, credentials or returned household content.
//
// Real routes, real signed sessions and device sessions, real D1 migrations.
// Household A's chore and event carry canary titles; household B's rows carry
// FOREIGN, which must never reach a response or a log line.
import bcrypt from "bcryptjs";
import type { NextRequest } from "next/server";
import { routeRequest, sessionToken, useD1 } from "@/__tests__/helpers/d1-harness";
import { prepareD1DeviceSession } from "@/lib/cloudflare/device-sessions";
import { deviceClock } from "@/lib/device-http";
import { GET as chores } from "@/app/api/chores/route";
import { GET as events } from "@/app/api/events/route";
import { GET as lists } from "@/app/api/lists/route";
import { GET as boardVersion } from "@/app/api/family/board-version/route";
import { POST as login } from "@/app/api/auth/login/route";
import { GET as deviceToday } from "@/app/api/device/today/route";
import { GET as deviceVersion } from "@/app/api/device/today/version/route";

const FAMILY_A = "family-A";
const FAMILY_B = "family-B";
const FOREIGN = "FOREIGN";
const PARENT_A = "parent-a";
const PARENT_B = "parent-b";

const routes = [
  ["/api/chores", "GET", chores, "person"],
  ["/api/events", "GET", events, "person"],
  ["/api/lists", "GET", lists, "person"],
  ["/api/family/board-version", "GET", boardVersion, "person"],
  ["/api/auth/login", "POST", login, "login"],
  ["/api/device/today", "GET", deviceToday, "device"],
  ["/api/device/today/version", "GET", deviceVersion, "device"],
] as const;
type Handler = (request: NextRequest) => Promise<Response>;
const requestId = "core-timing-0001";
const sensitive = [
  "private-note",
  "private-cookie",
  "private-body",
  "parent-a@example.test",
  "parent-a-password",
  FAMILY_A,
  FOREIGN,
  "Home dishes",
  "Home dentist",
];

/**
 * A Set-Cookie the response wrote, or undefined. `expires` is dropped: Next
 * derives it from `maxAge` at call time, so two calls differ by milliseconds.
 */
function setCookie(res: Response, name: string): { value: string; options: Record<string, unknown> } | undefined {
  const cookie = (res as unknown as { cookies?: { get(n: string): ({ name: string; value: string } & Record<string, unknown>) | undefined } }).cookies?.get(name);
  if (!cookie) return undefined;
  const { name: _name, value, expires: _expires, ...options } = cookie;
  void [_name, _expires];
  return { value, options };
}

// The Worker's private password-compute service binding (env.PASSWORD_COMPUTE),
// answered in-process with bcryptjs.
const PASSWORD_COMPUTE = {
  async fetch(request: Request) {
    const payload = (await request.json()) as { operation: string; secret: string; encodedHash?: string };
    if (payload.operation.startsWith("hash-")) return Response.json({ hash: bcrypt.hashSync(payload.secret, 4) });
    return Response.json({ ok: bcrypt.compareSync(payload.secret, payload.encodedHash ?? "") });
  },
};

describe("core route timing on D1", () => {
  const d1 = useD1({ env: { PASSWORD_COMPUTE } });
  let deviceAccess = "";
  // The device board stamps `generatedAt` from the device clock: freeze it so
  // the timed and untimed responses are comparable.
  const realDeviceNow = deviceClock.now;
  beforeEach(() => {
    const frozen = new Date();
    deviceClock.now = () => new Date(frozen.getTime());
  });
  afterEach(() => {
    deviceClock.now = realDeviceNow;
  });

  let log: jest.SpyInstance;
  const savedLog = process.env.ROUTE_TIMING_LOG;
  const savedRate = process.env.ROUTE_TIMING_SAMPLE_RATE;
  const savedShared = process.env.SHARED_DEVICE_ENABLED;
  beforeEach(async () => {
    process.env.SHARED_DEVICE_ENABLED = "true";
    const now = new Date();
    const today = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z");
    d1.seed.household({
      id: FAMILY_A,
      name: "Household A",
      members: [{ id: PARENT_A, role: "parent", name: "Parent A", password: bcrypt.hashSync("parent-a-password", 4), email_verified: true }],
    });
    d1.seed.household({ id: FAMILY_B, name: `${FOREIGN} household`, members: [{ id: PARENT_B, role: "parent", name: `${FOREIGN} parent` }] });
    d1.insert("Chore", [
      { id: "chore-a", family_id: FAMILY_A, title: "Home dishes", assigned_to: PARENT_A, due_date: today, created_by: PARENT_A },
      { id: "chore-b", family_id: FAMILY_B, title: `${FOREIGN} dishes`, assigned_to: PARENT_B, due_date: today, created_by: PARENT_B },
    ]);
    d1.insert("Event", [
      { id: "event-a", family_id: FAMILY_A, title: "Home dentist", start_time: new Date(now.getTime() + 3_600_000), end_time: new Date(now.getTime() + 7_200_000), created_by: PARENT_A },
      { id: "event-b", family_id: FAMILY_B, title: `${FOREIGN} dentist`, start_time: new Date(now.getTime() + 3_600_000), end_time: new Date(now.getTime() + 7_200_000), created_by: PARENT_B },
    ]);
    d1.insert("HouseholdDevice", { id: "device-d1", family_id: FAMILY_A, label: "Kitchen tablet", platform: "android" });
    const session = prepareD1DeviceSession(d1.db, "device-d1", FAMILY_A, now);
    await d1.db.batch(session.statements);
    deviceAccess = session.tokens.accessToken;
    delete process.env.ROUTE_TIMING_LOG;
    delete process.env.ROUTE_TIMING_SAMPLE_RATE;
    log = jest.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    log.mockRestore();
    if (savedLog === undefined) delete process.env.ROUTE_TIMING_LOG;
    else process.env.ROUTE_TIMING_LOG = savedLog;
    if (savedRate === undefined) delete process.env.ROUTE_TIMING_SAMPLE_RATE;
    else process.env.ROUTE_TIMING_SAMPLE_RATE = savedRate;
    if (savedShared === undefined) delete process.env.SHARED_DEVICE_ENABLED;
    else process.env.SHARED_DEVICE_ENABLED = savedShared;
  });

  function makeRequest(route: string, method: string, kind: string, authorized: boolean) {
    const cookies = ["fp_private=private-cookie"];
    if (authorized && kind === "person") cookies.push(`session_token=${sessionToken(PARENT_A)}`);
    if (authorized && kind === "device") cookies.push(`fp_device=${deviceAccess}`);
    return routeRequest(route, {
      method,
      query: { note: "private-note", familyId: FAMILY_A },
      headers: {
        "x-request-id": requestId,
        cookie: cookies.join("; "),
        authorization: "private-body",
      },
      body: kind === "login" && authorized ? { email: "parent-a@example.test", password: "parent-a-password" } : undefined,
    });
  }

  function expectLine(route: string, method: string, status: number) {
    expect(log).toHaveBeenCalledTimes(1);
    const serialized = String(log.mock.calls[0][0]);
    const line = JSON.parse(serialized);
    expect(Object.keys(line).sort()).toEqual([
      "durationMs",
      "event",
      "level",
      "method",
      "release",
      "requestId",
      "route",
      "status",
      "ts",
    ]);
    expect(line).toMatchObject({
      event: "http.request",
      level: "info",
      route,
      method,
      status,
      requestId,
    });
    expect(line.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(line.durationMs)).toBe(true);
    expect(line.release).toMatch(/^(unknown|[a-f0-9]{12})$/);
    expect(Number.isNaN(Date.parse(line.ts))).toBe(false);
    for (const value of sensitive) expect(serialized).not.toContain(value);
    expect(serialized).not.toContain("?");
  }

  // With a real database the successful set runs too (the fake-Prisma suite
  // could only exercise refusals). Each request runs on a fresh database.
  for (const authorized of [false, true]) {
    describe(authorized ? "successful core requests" : "refused core requests", () => {
      it.each(routes)("%s preserves response/cookies while timing is opt-in", async (route, method, handler, kind) => {
        const call = handler as unknown as Handler;
        const off = await call(makeRequest(route, method, kind, authorized));
        const expectedStatus = authorized ? 200 : kind === "login" ? 400 : 401;
        expect(off.status).toBe(expectedStatus);
        const offBody = await off.json();
        expect(JSON.stringify(offBody)).not.toContain(FOREIGN);
        expect(log).not.toHaveBeenCalled();

        process.env.ROUTE_TIMING_LOG = "1";
        const on = await call(makeRequest(route, method, kind, authorized));
        expect(on.status).toBe(off.status);
        const onBody = await on.json();
        // Login mints a fresh session per call; everything else is identical.
        if (kind === "login" && authorized) expect(Object.keys(onBody).sort()).toEqual(Object.keys(offBody).sort());
        else expect(onBody).toEqual(offBody);
        expect(on.headers.get("X-Request-Id")).toBe(requestId);
        for (const name of ["Cache-Control", "Retry-After"]) expect(on.headers.get(name)).toBe(off.headers.get(name));
        const beforeCookie = setCookie(off, "session_token");
        const afterCookie = setCookie(on, "session_token");
        expect(afterCookie?.options).toEqual(beforeCookie?.options);
        expect(Boolean(afterCookie?.value)).toBe(kind === "login" && authorized);
        expectLine(route, method, expectedStatus);
      });
    });
  }
});
