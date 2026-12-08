
import { checkRateLimit } from "@/lib/rate-limit-db";

let keyCounter = 0;
const nextKey = () => `rate-limit-test:${++keyCounter}`;

describe("Postgres-backed rate limiter contract", () => {
  it("rejects the request after the configured limit", async () => {
    const key = nextKey();

    await checkRateLimit(key, 2, 60_000);
    await checkRateLimit(key, 2, 60_000);
    const blocked = await checkRateLimit(key, 2, 60_000);

    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.remaining).toBe(0);
  });
});
