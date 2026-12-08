import { useD1 } from "@/__tests__/helpers/d1-harness";
import { GET as health } from "@/app/api/health/route";
import { GET as live } from "@/app/api/health/live/route";

const ORIGINAL = {
  JWT_SECRET: process.env.JWT_SECRET,
  RELEASE_SHA: process.env.RELEASE_SHA,
};

async function call(handler: () => Promise<Response>) {
  const res = await handler();
  return { status: res.status, headers: res.headers, body: await res.json() };
}

beforeEach(() => {
  process.env.JWT_SECRET = "a".repeat(32);
  delete process.env.RELEASE_SHA;
});

afterAll(() => {
  for (const [k, v] of Object.entries(ORIGINAL)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("GET /api/health (readiness) with D1", () => {
  useD1();

  it("is healthy when D1 answers and JWT_SECRET is set", async () => {
    process.env.RELEASE_SHA = "abc123def456";
    const { status, headers, body } = await call(health);
    expect(status).toBe(200);
    expect(body).toEqual({ status: "healthy" });
    expect(headers.get("X-Release-Commit")).toBe("abc123def456");
  });

  it("does not disclose when JWT_SECRET is missing", async () => {
    delete process.env.JWT_SECRET;
    const { status, body } = await call(health);
    expect(status).toBe(503);
    expect(body).toEqual({ status: "degraded" });
  });
});

describe("GET /api/health (readiness) without D1", () => {
  it("returns only a degraded status when the database cannot be reached", async () => {
    const { status, body } = await call(health);
    expect(status).toBe(503);
    expect(body).toEqual({ status: "degraded" });
  });
});

describe("GET /api/health/live (liveness)", () => {
  it("returns 200 even when the database is unreachable", async () => {
    delete process.env.JWT_SECRET;
    const { status, body } = await call(live);
    expect(status).toBe(200);
    expect(body.status).toBe("alive");
  });
});
