/** Confirms a reviewed assistant action by calling the D1 domain kernels directly.
 * Versioned endpoint prevents old replicas from ignoring a freshness header. */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  boundedRequestText,
  RequestBodyTooLarge,
} from "@/lib/bounded-request-text";
import { readIdempotencyKey } from "@/lib/idempotency";
import {
  assistantConfirmationKind,
  ASSISTANT_SOURCE_PROOF_HEADER,
  ASSISTANT_TARGET_PROOF_HEADER,
} from "@/lib/assistant-reference-contract";
import {
  readAssistantSourceProof,
  AssistantSourceRefused,
  assistantSourceGuard,
} from "@/lib/assistant-source-proof";
import { assistantDeleteTargetGuard } from "@/lib/assistant-delete-target";
import {
  d1AssistantIdempotencyError,
  executeD1AssistantAction,
} from "@/lib/cloudflare/assistant-actions";
export const dynamic = "force-dynamic";
const input = z
  .object({
    kind: assistantConfirmationKind,
    sourceProof: z.string().min(1).max(4096).optional(),
    profileRevision: z.number().int().min(0).max(2147483647).optional(),
    body: z.record(z.string(), z.unknown()),
    targetProof: z.string().min(1).max(4096).optional(),
  })
  .strict();
// The confirmable kinds; no legacy unchecked fallback for unrecognized domains.
const CONFIRMABLE_KINDS: ReadonlySet<string> = new Set([
  "event_delete",
  "chore_delete",
  "list_delete",
  "event_create",
  "chore_create",
  "list_create",
  "note_create",
  "grocery_add",
]);
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    if (!key) throw new AssistantSourceRefused();
    let command: z.infer<typeof input>;
    try {
      command = input.parse(
        JSON.parse(await boundedRequestText(request, 64000)),
      );
    } catch (error) {
      return NextResponse.json(
        { error: "Invalid confirmation" },
        {
          status: error instanceof RequestBodyTooLarge ? 413 : 400,
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    }
    const profileAssignment =
      command.kind === "chore_create" && command.body.protocol === 2;
    if (profileAssignment && command.profileRevision === undefined)
      throw new AssistantSourceRefused();
    if (!profileAssignment && command.profileRevision !== undefined)
      throw new AssistantSourceRefused();
    // A profile-only chore can be reviewed manually without transmitting Today.
    // Every other action still requires its signed contextual source basis.
    if (!command.sourceProof && !profileAssignment)
      throw new AssistantSourceRefused();
    if (command.sourceProof) {
      readAssistantSourceProof(
        command.sourceProof,
        {
          userId: auth.user.id,
          familyId: auth.user.family_id,
          role: auth.user.role,
          generation: auth.payload?.tv ?? 0,
        },
        command.kind,
      );
    }
    if (!CONFIRMABLE_KINDS.has(command.kind)) throw new AssistantSourceRefused();
    if (command.kind.endsWith("_delete") && !command.targetProof)
      throw new AssistantSourceRefused();
    // Proofs are signed for exactly this owner (no display name), as the
    // review endpoint issues them; the kernels also receive the actor's name.
    const owner = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    };
    const actor = { ...owner, name: auth.user.name };
    // The proofs arrive in the confirmed body; the guards read them as the
    // canonical proof headers, never from caller-supplied request headers.
    const proofs = new Headers();
    if (command.sourceProof)
      proofs.set(ASSISTANT_SOURCE_PROOF_HEADER, command.sourceProof);
    if (command.targetProof)
      proofs.set(ASSISTANT_TARGET_PROOF_HEADER, command.targetProof);
    const sourceGuard = command.sourceProof
      ? assistantSourceGuard({ headers: proofs }, owner, command.kind)
      : undefined;
    let targetGuard;
    const deleteKind =
      command.kind === "event_delete" ||
      command.kind === "chore_delete" ||
      command.kind === "list_delete"
        ? command.kind
        : null;
    if (deleteKind) {
      const field =
        deleteKind === "event_delete"
          ? "eventId"
          : deleteKind === "chore_delete"
            ? "choreId"
            : "listId";
      const targetId = command.body[field];
      if (typeof targetId !== "string" || !targetId)
        throw new AssistantSourceRefused();
      targetGuard = assistantDeleteTargetGuard(
        { headers: proofs },
        owner,
        deleteKind,
        targetId,
        Boolean(sourceGuard),
      );
    }
    try {
      const result = await executeD1AssistantAction(
        actor,
        {
          kind: command.kind,
          body: command.body,
          profileRevision: command.profileRevision,
        },
        key,
        { sourceGuard, targetGuard },
      );
      return NextResponse.json(result.body, {
        status: result.status,
        headers: {
          "Cache-Control": "private, no-store",
          ...(result.replayed ? { "Idempotency-Replayed": "true" } : {}),
        },
      });
    } catch (error) {
      const idempotency = d1AssistantIdempotencyError(error);
      if (idempotency)
        return NextResponse.json(idempotency.body, {
          status: idempotency.status,
          headers: { "Cache-Control": "private, no-store" },
        });
      throw error;
    }
  } catch (error) {
    if (error instanceof AssistantSourceRefused) return error.response();
    // Delegated effect could have committed. Never label an unknown error as
    // a proven source refusal or automatically retry it.
    return NextResponse.json(
      { error: "Confirmation unavailable. Check the app before trying again." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
