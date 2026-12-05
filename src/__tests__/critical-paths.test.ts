// Critical-path tests for Family Planner
// These run with `jest --passWithNoTests` so they're optional, but if they fail
// it usually means a regression that will break production.

// Mock next/server to avoid pulling in the full Next.js runtime
jest.mock("next/server", () => ({
  NextResponse: {
    json: (data: unknown, init?: ResponseInit) => ({
      status: init?.status || 200,
      json: async () => data,
      cookies: { set: jest.fn() },
    }),
    redirect: (url: URL | string) => ({
      status: 307,
      headers: {
        get: (k: string) => (k === "Location" ? url.toString() : null),
      },
    }),
    next: () => ({
      headers: { set: jest.fn() },
    }),
  },
}));

import {
  signToken,
  verifyToken,
  getJwtSecret,
  hashPassword,
  verifyPassword,
} from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit-db";

describe("Auth", () => {
  describe("signToken / verifyToken", () => {
    const SECRET = process.env.JWT_SECRET || "test-secret";

    beforeAll(() => {
      process.env.JWT_SECRET = SECRET;
    });

    it("round-trips a valid payload", () => {
      const token = signToken({ userId: "u1", email: "a@b.com" });
      const decoded = verifyToken(token);
      expect(decoded).toEqual({
        userId: "u1",
        email: "a@b.com",
        role: undefined,
        family_id: null,
        tv: 0,
        sid: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
      });
      expect(verifyToken(signToken({ userId: "u1", email: "a@b.com" }))?.sid).not.toBe(decoded?.sid);
    });

    it("treats a token minted before the tv claim as generation 0", () => {
      // Sessions issued before token_version existed must keep working after
      // deploy, because the DB column defaults to 0.
      const token = signToken({ userId: "u1", email: "a@b.com" });
      expect(verifyToken(token)?.tv).toBe(0);
    });

    it("round-trips a bumped session generation", () => {
      const token = signToken({ userId: "u1", email: "a@b.com", tv: 3 });
      expect(verifyToken(token)?.tv).toBe(3);
    });

    it("rejects garbage tokens", () => {
      expect(verifyToken("not-a-jwt")).toBeNull();
    });

    it("rejects tampered tokens", () => {
      const token = signToken({ userId: "u1", email: "a@b.com" });
      const tampered = token.slice(0, -3) + "xyz";
      expect(verifyToken(tampered)).toBeNull();
    });

    it("signs with HS256 and accepts no other algorithm, even with the right secret", () => {
      const token = signToken({ userId: "u1", email: "a@b.com" });
      const header = JSON.parse(
        Buffer.from(token.split(".")[0], "base64url").toString(),
      );
      expect(header.alg).toBe("HS256");
      const jwt = jest.requireActual("jsonwebtoken");
      const hs512 = jwt.sign(
        { userId: "u1", email: "a@b.com" },
        getJwtSecret(),
        { algorithm: "HS512" },
      );
      expect(verifyToken(hs512)).toBeNull();
    });
  });

  describe("hashPassword / verifyPassword", () => {
    it("hashes and verifies a password", async () => {
      const hash = await hashPassword("correct-horse-battery-staple");
      expect(hash).not.toBe("correct-horse-battery-staple");
      expect(await verifyPassword("correct-horse-battery-staple", hash)).toBe(
        true,
      );
      expect(await verifyPassword("wrong", hash)).toBe(false);
    });

    it("safeVerifyPassword returns false for null hash", async () => {
      const { safeVerifyPassword } = await import("@/lib/auth");
      expect(await safeVerifyPassword("any", null)).toBe(false);
    });

    it("the dummy hash is a well-formed cost-12 bcrypt hash, so a missing account costs a full compare", async () => {
      const bcrypt = await import("bcryptjs");
      const { DUMMY_HASH } = await import("@/lib/auth");
      expect(DUMMY_HASH).toMatch(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/);
      expect(bcrypt.getRounds(DUMMY_HASH)).toBe(12);
      // A malformed hash is rejected in ~1 ms; a real cost-12 compare takes far longer.
      const started = Date.now();
      expect(await bcrypt.compare("any", DUMMY_HASH)).toBe(false);
      expect(Date.now() - started).toBeGreaterThan(20);
    });
  });

  describe("checkRateLimit", () => {
    it("allows up to maxAttempts", async () => {
      const key = `test:${Date.now()}-${Math.random()}`;
      for (let i = 0; i < 5; i++) {
        const r = await checkRateLimit(key, 5, 60000);
        expect(r.allowed).toBe(true);
      }
    });

    it("blocks after maxAttempts", async () => {
      const key = `test:${Date.now()}-${Math.random()}`;
      for (let i = 0; i < 3; i++) await checkRateLimit(key, 3, 60000);
      const blocked = await checkRateLimit(key, 3, 60000);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterMs).toBeGreaterThan(0);
    });

    it("returns remaining count", async () => {
      const key = `test:${Date.now()}-${Math.random()}`;
      const r1 = await checkRateLimit(key, 5, 60000);
      expect(r1.remaining).toBe(4);
      const r2 = await checkRateLimit(key, 5, 60000);
      expect(r2.remaining).toBe(3);
    });
  });
});

describe("Gamification (client-safe)", () => {
  const {
    calculateChoreXP,
    streakBonus,
    xpForNextLevel,
    DIFFICULTY_MULTIPLIER,
    BASE_XP,
  } = require("@/lib/gamification");

  it("BASE_XP is 10 (default chore points)", () => {
    expect(BASE_XP).toBe(10);
  });

  it("easy difficulty has 1x multiplier", () => {
    expect(DIFFICULTY_MULTIPLIER.easy).toBe(1);
  });

  it("hard difficulty has 2x multiplier", () => {
    expect(DIFFICULTY_MULTIPLIER.hard).toBe(2);
  });

  it("streak bonus caps at 100% (10 days)", () => {
    expect(streakBonus(0)).toBe(1.0);
    expect(streakBonus(5)).toBeCloseTo(1.5);
    expect(streakBonus(10)).toBe(2.0);
    expect(streakBonus(100)).toBe(2.0); // cap
  });

  it("calculateChoreXP respects difficulty + streak", () => {
    // 10 base * 2.0 (hard) * 1.0 (no streak) = 20
    expect(calculateChoreXP("hard", 0, 10)).toBe(20);
    // 10 base * 1.5 (medium) * 1.5 (5-day streak) = 23 (rounded)
    expect(calculateChoreXP("medium", 5, 10)).toBe(23);
  });

  it("xpForNextLevel scales with level", () => {
    expect(xpForNextLevel(1)).toBe(100);
    expect(xpForNextLevel(5)).toBe(500);
  });
});

describe("Validations", () => {
  const {
    createRewardSchema,
    createEventSchema,
    updateEventSchema,
    registerSchema,
    loginSchema,
    completeChoreSchema,
  } = require("@/lib/validations");

  it("createRewardSchema accepts the new shape (name + cost, not title + point_cost)", () => {
    const result = createRewardSchema.safeParse({
      name: "Test",
      cost: 50,
      icon: "🎁",
    });
    expect(result.success).toBe(true);
  });

  it("createRewardSchema rejects old shape", () => {
    const result = createRewardSchema.safeParse({
      title: "Test",
      point_cost: 50,
    });
    expect(result.success).toBe(false);
  });

  it("registerSchema requires email, password, name", () => {
    expect(
      registerSchema.safeParse({
        email: "a@b.com",
        password: "longenough",
        name: "X",
      }).success,
    ).toBe(true);
    expect(
      registerSchema.safeParse({
        email: "a@b.com",
        password: "short",
        name: "X",
      }).success,
    ).toBe(false);
  });

  it("loginSchema requires email + password", () => {
    expect(
      loginSchema.safeParse({ email: "a@b.com", password: "x" }).success,
    ).toBe(true);
  });

  it("completeChoreSchema allows null photoUrl (regression test for nullable fix)", () => {
    const result = completeChoreSchema.safeParse({
      choreId: "c1",
      photoUrl: null,
    });
    expect(result.success).toBe(true);
  });

  it("event schemas accept null optional text sent by calendar forms", () => {
    expect(
      createEventSchema.safeParse({
        title: "Family dinner",
        description: null,
        location: null,
        start_time: "2026-09-12T14:45",
        end_time: "2026-09-12T15:30",
      }).success,
    ).toBe(true);

    expect(
      updateEventSchema.safeParse({
        eventId: "event-1",
        description: null,
        location: null,
      }).success,
    ).toBe(true);
  });
});

describe("CSRF protection", () => {
  const { generateCsrfToken, validateCsrf } = require("@/lib/csrf");

  it("generateCsrfToken returns 64-char hex", () => {
    const token = generateCsrfToken();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
  });

  it("generateCsrfToken returns different tokens each call", () => {
    const a = generateCsrfToken();
    const b = generateCsrfToken();
    expect(a).not.toBe(b);
  });

  it("validateCsrf returns null for GET (safe method)", () => {
    const req = {
      method: "GET",
      cookies: { get: () => undefined },
      headers: { get: () => null },
    } as any;
    expect(validateCsrf(req)).toBeNull();
  });

  it("validateCsrf rejects POST without cookie", () => {
    const req = {
      method: "POST",
      cookies: { get: () => undefined },
      headers: { get: () => null },
    } as any;
    const result = validateCsrf(req);
    expect(result).not.toBeNull();
    expect(result?.status).toBe(403);
  });

  it("validateCsrf rejects POST without header", () => {
    const req = {
      method: "POST",
      cookies: { get: () => ({ value: "abc" }) },
      headers: { get: () => null },
    } as any;
    const result = validateCsrf(req);
    expect(result?.status).toBe(403);
  });

  it("validateCsrf rejects POST with mismatched token", () => {
    const token = "a".repeat(64);
    const wrong = "b".repeat(64);
    const req = {
      method: "POST",
      cookies: { get: () => ({ value: token }) },
      headers: { get: () => wrong },
    } as any;
    const result = validateCsrf(req);
    expect(result?.status).toBe(403);
  });

  it("validateCsrf answers 403, not a crash, for a non-ASCII header of the same length", () => {
    const token = "a".repeat(64);
    // 64 characters but 65 UTF-8 bytes: timingSafeEqual would throw on it.
    const sameLength = "é" + "a".repeat(63);
    const req = {
      method: "POST",
      cookies: { get: () => ({ value: token }) },
      headers: { get: () => sameLength },
    } as any;
    expect(() => validateCsrf(req)).not.toThrow();
    expect(validateCsrf(req)?.status).toBe(403);
  });

  it("validateCsrf accepts POST with matching token", () => {
    const token = generateCsrfToken();
    const req = {
      method: "POST",
      cookies: { get: () => ({ value: token }) },
      headers: { get: () => token },
    } as any;
    expect(validateCsrf(req)).toBeNull();
  });
});

describe("Parent-only financial access", () => {
  const { requireParent } = require("@/lib/api-auth");

  it("allows parents", () => {
    expect(requireParent("parent")).toBeNull();
  });

  it.each(["teen", "child", undefined])(
    "rejects non-parent role %s",
    (role) => {
      const result = requireParent(role);
      expect(result).not.toBeNull();
      expect(result.status).toBe(403);
    },
  );
});
