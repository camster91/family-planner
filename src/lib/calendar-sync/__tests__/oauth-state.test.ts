// OAuth PKCE (#264). Stored state (single use, expiry, member/household/
// provider binding, hash-only storage) is covered on D1 by
// src/lib/cloudflare/__tests__/calendar-two-way-sync.d1.test.ts.

import { createHash } from "crypto";
import { pkcePair } from "../oauth";

describe("OAuth PKCE", () => {
  it("PKCE pairs are S256 and unique", () => {
    const a = pkcePair();
    const b = pkcePair();
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.verifier.length).toBeGreaterThanOrEqual(43);
    expect(createHash("sha256").update(a.verifier).digest("base64url")).toBe(a.challenge);
  });
});
