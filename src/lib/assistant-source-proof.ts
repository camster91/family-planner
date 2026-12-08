import { normalizeFeatures, type FamilyFeatures } from "./features";
/** Context freshness only: never a role, approval, write tool or replay receipt.
 * Canonical effects own permission, membership locks, validation and receipts. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";
import { getJwtSecret } from "./auth";
import { memberIdentityIdSchema as id } from "./member-subject-contract";
import { assistantGroundingLeaseCurrent } from "./assistant-grounding-lease";
import { isAssistantTodayEnabled } from "./assistant-today-capability";
import {
  isAssistantReferencesEnabled,
  loadReferencedAssistantToday,
  type AssistantReferenceCatalog
} from "./assistant-references";
import {
  ASSISTANT_SOURCE_PROOF_HEADER,
  assistantConfirmationKind,
  type AssistantConfirmationKind,
} from "./assistant-reference-contract";
import type { AssistantTodayTransportContext } from "./assistant-context-schema";
export const isAssistantConfirmationEnabled = () =>
  process.env.FAMILY_ASSISTANT_CONFIRMATION_READY === "1" &&
  isAssistantReferencesEnabled() &&
  isAssistantTodayEnabled();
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
    kind: assistantConfirmationKind,
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    timeZone: z.string().min(1).max(100),
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    context: z.string().regex(/^[a-f0-9]{64}$/),
    catalog: z.string().regex(/^[a-f0-9]{64}$/),
    features: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type AssistantProofActor = {
  userId: string;
  familyId: string;
  role: string;
  generation: number;
};
const mac = (domain: string, value: unknown, key: string) =>
  createHmac("sha256", key)
    .update(JSON.stringify([domain, value]))
    .digest("hex");
export class AssistantSourceRefused extends Error {
  readonly code = "ASSISTANT_SOURCE_REFUSED";
  constructor() {
    super(
      "The source information changed, expired or could not be checked. Refresh Today or use the app controls.",
    );
  }
  response() {
    return Response.json(
      { error: this.message, code: this.code },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
export function issueAssistantSourceProof(
  owner: AssistantProofActor,
  kind: AssistantConfirmationKind,
  context: AssistantTodayTransportContext,
  catalog: AssistantReferenceCatalog,
  features: FamilyFeatures,
  key = getJwtSecret(),
) {
  const payload = proofSchema.parse({
    v: 1,
    owner,
    kind,
    issuedAt: context.generatedAt,
    expiresAt: context.expiresAt,
    timeZone: context.viewer.timeZone,
    localDate: context.viewer.localDate,
    context: mac("assistant-context.v1", context, key),
    catalog: mac("assistant-catalog.v1", catalog, key),
    features: mac("assistant-features.v1", normalizeFeatures(features), key),
  });
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `asb1.${encoded}.${mac("assistant-proof.v1", encoded, key)}`;
}
/** Decode has no expiry check: an already-completed canonical receipt can be
 * replayed under current authority after the context lease expires. */
export function readAssistantSourceProof(
  token: string,
  actor: AssistantProofActor,
  kind: AssistantConfirmationKind,
  key = getJwtSecret(),
) {
  try {
    if (token.length > 4096) throw new Error();
    const parts = /^asb1\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(token);
    if (
      !parts ||
      !timingSafeEqual(
        Buffer.from(parts[2], "hex"),
        Buffer.from(mac("assistant-proof.v1", parts[1], key), "hex"),
      )
    )
      throw new Error();
    const bytes = Buffer.from(parts[1], "base64url");
    if (bytes.toString("base64url") !== parts[1]) throw new Error();
    const payload = proofSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (
      payload.kind !== kind ||
      payload.owner.userId !== actor.userId ||
      payload.owner.familyId !== actor.familyId ||
      payload.owner.role !== actor.role ||
      payload.owner.generation !== actor.generation
    )
      throw new Error();
    return payload;
  } catch {
    throw new AssistantSourceRefused();
  }
}
function leaseCurrent(payload: z.infer<typeof proofSchema>, now: number) {
  return assistantGroundingLeaseCurrent(
    {
      generatedAt: payload.issuedAt,
      expiresAt: payload.expiresAt,
      viewer: { timeZone: payload.timeZone, localDate: payload.localDate },
    },
    now,
  );
}
/** Shared authenticated payload checks for the native D1 effect guard. */
export function assistantSourceSnapshotCurrent(
  payload: ReturnType<typeof readAssistantSourceProof>,
  snapshot: NonNullable<Awaited<ReturnType<typeof loadReferencedAssistantToday>>>,
  features: unknown,
  now = Date.now(),
) {
  const key = getJwtSecret();
  return isAssistantConfirmationEnabled() && leaseCurrent(payload, now) &&
    mac("assistant-features.v1", normalizeFeatures(features), key) === payload.features &&
    mac("assistant-context.v1", snapshot.context, key) === payload.context &&
    mac("assistant-catalog.v1", snapshot.catalog, key) === payload.catalog;
}
/** First millisecond outside the lease, including a local-midnight boundary. */
export function assistantSourceLeaseEnd(payload: ReturnType<typeof readAssistantSourceProof>) {
  let start = Date.parse(payload.issuedAt), end = Date.parse(payload.expiresAt);
  if (!leaseCurrent(payload, start)) throw new AssistantSourceRefused();
  while (end - start > 1) {
    const middle = Math.floor((start + end) / 2);
    if (leaseCurrent(payload, middle)) start = middle;
    else end = middle;
  }
  return end;
}

export type AssistantSourceGuard = {
  actor: AssistantProofActor;
  /** Original signed context; only native D1 verification may consume it. */
  d1?: { token: string; kind: AssistantConfirmationKind };
  /** Caller already holds actor and household membership locks. */
  authorize: (tx: Prisma.TransactionClient) => Promise<void>;
  /** Recheck gates/lease after any intervening canonical target-lock waits. */
  assertCurrent?: () => void;
  /** After completed-receipt replay, before the first effect in the same tx. */
};
export function assistantSourceGuard(
  request: Pick<NextRequest, "headers">,
  actor: AssistantProofActor,
  kind: AssistantConfirmationKind,
): AssistantSourceGuard | undefined {
  const token = request.headers.get(ASSISTANT_SOURCE_PROOF_HEADER);
  if (token === null) return undefined;
  const payload = readAssistantSourceProof(token, actor, kind);
  const authorize = async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id"=${actor.userId} AND "family_id"=${actor.familyId} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "Family" WHERE "id"=${actor.familyId} FOR SHARE`;
    const current = await tx.user.findUnique({
      where: { id: actor.userId },
      select: { family_id: true, role: true, token_version: true },
    });
    if (
      !current ||
      current.family_id !== actor.familyId ||
      current.role !== actor.role ||
      current.token_version !== actor.generation
    )
      throw new AssistantSourceRefused();
  };
  return {
    actor,
    d1: { token, kind },
    authorize,
    assertCurrent() {
      if (
        !isAssistantConfirmationEnabled() ||
        !leaseCurrent(payload, Date.now())
      )
        throw new AssistantSourceRefused();
    },
  };
}
