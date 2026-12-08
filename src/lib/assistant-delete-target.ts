/** Server-only, short-lived exact-target review. No content in signed tokens. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getJwtSecret } from "./auth";
import { canonicalRequestJson } from "./idempotency-request-json";
import { memberIdentityIdSchema as id } from "./member-subject-contract";
import {
  AssistantSourceRefused,
  isAssistantConfirmationEnabled,
  type AssistantProofActor,
} from "./assistant-source-proof";
import {
  assistantDeleteKind,
  ASSISTANT_TARGET_PROOF_HEADER,
} from "./assistant-reference-contract";

export type DeleteKind = z.infer<typeof assistantDeleteKind>;
type Row = Record<string, unknown>;
const ownerSchema = z
  .object({
    userId: id,
    familyId: id,
    role: z.enum(["parent", "teen"]),
    generation: z.number().int().min(0).max(2147483647),
  })
  .strict();
const proofSchema = z
  .object({
    v: z.literal(1),
    owner: ownerSchema,
    kind: assistantDeleteKind,
    id,
    issuedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const digest = (domain: string, input: unknown, key = getJwtSecret()) =>
  createHmac("sha256", key)
    .update(canonicalRequestJson([domain, input]))
    .digest("hex");
export type DeleteSnapshot = { row: Row; children: Row[][] };

export function issueDeleteTargetProof(
  actor: AssistantProofActor,
  kind: DeleteKind,
  targetId: string,
  snapshot: DeleteSnapshot,
  now = Date.now(),
  key = getJwtSecret(),
) {
  const payload = proofSchema.parse({
    v: 1,
    owner: actor,
    kind,
    id: targetId,
    issuedAt: now,
    expiresAt: now + 60000,
    fingerprint: digest("assistant-delete-snapshot.v1", snapshot, key),
  });
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `adt1.${encoded}.${digest("assistant-delete-proof.v1", encoded, key)}`;
}
/** Expiry belongs to new-effect verification; completed receipts may replay. */
export function readDeleteTargetProof(
  token: string,
  actor: AssistantProofActor,
  kind: DeleteKind,
  targetId: string,
  key = getJwtSecret(),
) {
  try {
    if (token.length > 4096) throw new Error();
    const parts = /^adt1\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(token);
    if (
      !parts ||
      !timingSafeEqual(
        Buffer.from(parts[2], "hex"),
        Buffer.from(digest("assistant-delete-proof.v1", parts[1], key), "hex"),
      )
    )
      throw new Error();
    const bytes = Buffer.from(parts[1], "base64url");
    if (bytes.toString("base64url") !== parts[1]) throw new Error();
    const payload = proofSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (
      // Compare the signed owner fields only: kernels may pass the actor with
      // extra display fields (a name) that the proof never carried.
      canonicalRequestJson(payload.owner) !==
        canonicalRequestJson({
          userId: actor.userId,
          familyId: actor.familyId,
          role: actor.role,
          generation: actor.generation,
        }) ||
      payload.kind !== kind ||
      payload.id !== targetId
    )
      throw new Error();
    return payload;
  } catch {
    throw new AssistantSourceRefused();
  }
}
/** Shared keyed fingerprint check; a native repository owns atomic reads. */
export function deleteTargetSnapshotCurrent(
  payload: ReturnType<typeof readDeleteTargetProof>, snapshot: DeleteSnapshot, now = Date.now(),
) {
  return isAssistantConfirmationEnabled() && now >= payload.issuedAt && now < payload.expiresAt &&
    payload.expiresAt - payload.issuedAt === 60000 &&
    digest("assistant-delete-snapshot.v1", snapshot) === payload.fingerprint;
}
export type DeleteTargetGuard = {
  d1?: { token: string; actor: AssistantProofActor; kind: DeleteKind; targetId: string };
  assertCurrent: () => void;
};
export function assistantDeleteTargetGuard(
  request: { headers: Headers },
  actor: AssistantProofActor,
  kind: DeleteKind,
  targetId: string,
  required: boolean,
): DeleteTargetGuard | undefined {
  const token = request.headers.get(ASSISTANT_TARGET_PROOF_HEADER);
  if (!token) {
    if (required) throw new AssistantSourceRefused();
    return undefined;
  }
  const payload = readDeleteTargetProof(token, actor, kind, targetId);
  const assertCurrent = () => {
    if (
      !isAssistantConfirmationEnabled() ||
      Date.now() < payload.issuedAt ||
      Date.now() >= payload.expiresAt ||
      payload.expiresAt - payload.issuedAt !== 60000
    )
      throw new AssistantSourceRefused();
  };
  return {
    d1: { token, actor, kind, targetId },
    assertCurrent,
  };
}
