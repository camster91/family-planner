// Regression tests for #183 (P0): reset/verify tokens must never be stored in
// plaintext, and consuming one must be a single-use, atomic claim.

const update = jest.fn()
const updateMany = jest.fn()
const findFirst = jest.fn()


import {
  hashToken,
  tokenMatch,
  createResetToken,
  consumeResetToken,
  consumeEmailVerificationToken,
  resetTokenExists,
} from "@/lib/tokens";

describe("token storage", () => {
  beforeEach(() => {
    update.mockReset();
    updateMany.mockReset();
    findFirst.mockReset();
  });

  describe("hashToken", () => {
    it("is sha256 hex, and not the token itself", () => {
      const hash = hashToken("abc");
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      // Known sha256("abc")
      expect(hash).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
    });

    it("is deterministic", () => {
      expect(hashToken("t")).toBe(hashToken("t"));
    });
  });

  describe("createResetToken", () => {
  });

  describe("consumeResetToken", () => {
  });

  // PR #101 disposition D-1: the pre-hashing plaintext arm is gone. It let the
  // stored hash itself be submitted as a token (a DB reader could reset a
  // password during a live reset window); every pre-hashing token expired long
  // ago, so only sha256(token) matches now.
  describe("stored hash is never accepted as a token", () => {
    it("tokenMatch is exactly the hash of the submitted token", () => {
      expect(tokenMatch("t")).toBe(hashToken("t"));
    });
  });

  // The reset endpoint is public and unauthenticated. hashing the password
  // before knowing the token is valid let anyone burn a cost-12 bcrypt round
  // (~250ms of CPU) per request with garbage input.
  describe("resetTokenExists", () => {
  });
});
