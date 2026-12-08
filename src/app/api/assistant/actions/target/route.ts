/** Read-only review of one user-selected canonical target. Never a model tool. */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  boundedRequestText,
  RequestBodyTooLarge,
} from "@/lib/bounded-request-text";
import { memberIdentityIdSchema } from "@/lib/member-subject-contract";
import {
  assistantDeleteKind,
  ASSISTANT_SOURCE_PROOF_HEADER,
} from "@/lib/assistant-reference-contract";
import {
  assistantSourceGuard,
  AssistantSourceRefused,
} from "@/lib/assistant-source-proof";
import { RoutineScheduleLegacyWriteError } from "@/lib/routine-schedule-legacy";
export const dynamic = "force-dynamic";
const input = z
  .object({
    kind: assistantDeleteKind,
    id: memberIdentityIdSchema,
    sourceProof: z.string().min(1).max(4096),
  })
  .strict();
const headers = { "Cache-Control": "private, no-store" };
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    let command: z.infer<typeof input>;
    try {
      command = input.parse(
        JSON.parse(await boundedRequestText(request, 8192)),
      );
    } catch (error) {
      return NextResponse.json(
        { error: "Invalid target review" },
        { status: error instanceof RequestBodyTooLarge ? 413 : 400, headers },
      );
    }
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    };
    const guard = assistantSourceGuard(
      {
        headers: new Headers({
          [ASSISTANT_SOURCE_PROOF_HEADER]: command.sourceProof,
        }),
      },
      actor,
      command.kind,
    )!;
    const { reviewD1DeleteTarget } =
      await import("@/lib/cloudflare/assistant-delete-target");
    const result = await reviewD1DeleteTarget(
      actor,
      command.kind,
      command.id,
      guard,
    );
    return NextResponse.json(result.body, { status: result.status, headers });
  } catch (error) {
    if (error instanceof AssistantSourceRefused) return error.response();
    if (error instanceof RoutineScheduleLegacyWriteError)
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 409, headers },
      );
    return NextResponse.json(
      {
        error:
          "Target review unavailable. Use the app controls or refresh Today.",
      },
      { status: 503, headers },
    );
  }
}
