// OAuth state + PKCE for connecting a calendar (#264).
//
// `state` is 256 bits of randomness. Only its SHA-256 is stored, together with
// the household, the member who started the flow, the provider, and the PKCE
// verifier (encrypted). The callback consumes it atomically, once, within
// STATE_TTL_MS, and only for the same signed-in member and household.

import { createHash, randomBytes } from "crypto";
export const STATE_TTL_MS = 10 * 60 * 1000;

export const hashState = (state: string) =>
  createHash("sha256").update(state, "utf8").digest("hex");

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export type ConsumeStateResult =
  | { ok: true; codeVerifier: string }
  | { ok: false; reason: "invalid" | "expired" | "replayed" | "wrong_user" };
