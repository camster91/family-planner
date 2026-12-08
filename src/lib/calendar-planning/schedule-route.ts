import {
  authorizeD1ScheduleActor,
  validatedD1ScheduleRead,
  d1ScheduleStorageAvailable,
  readD1ScheduleSnapshot,
  previewD1ScheduleQuery,
} from "@/lib/cloudflare/schedule-source";
import { writeD1ScheduleMove } from "@/lib/cloudflare/schedule-write";
import { reviewD1ScheduleRequest } from "@/lib/cloudflare/schedule-recovery";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  boundedRequestText,
  RequestBodyTooLarge,
} from "@/lib/bounded-request-text";
import {
  readIdempotencyKey,
  idempotencyError
} from "@/lib/idempotency";
import {
  ScheduleReviewError,
  scheduleReviewQuery,
  scheduleMoveCommand,
} from "./conflict-review";
import { scheduleReviewScopeClassic as scheduleReviewScope } from "./review-scope-classic";
import {
  scheduleReviewOwner,
  scheduleReviewReady,
  scheduleReviewWritingEnabled,
} from "./schedule-owner";
import {
  scheduleReadReply
} from "./schedule-http";
import { scheduleFailure } from "./schedule-server";
import {
  SCHEDULE_RECOVERY,
  SCHEDULE_OWNER_HEADER,
  scheduleRecoveryContext,
  scheduleRecoveryInput,
} from "./schedule-recovery";
export type ScheduleHttpMode =
  "read" | "preview" | "write" | "context" | "inspect";
const headers = { "Cache-Control": "private, no-store" };
const paramsSchema = z
  .object({
    targetId: z.string(),
    start: z.string(),
    end: z.string(),
    timeZone: z.string(),
  })
  .strict();
export async function handleScheduleHttp(
  request: NextRequest,
  mode: ScheduleHttpMode,
) {
  try {
    const [auth, refusal] = await authenticateWithFamily(request);
    if (refusal) {
      refusal.headers.set("Cache-Control", "private, no-store");
      return refusal;
    }
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      tokenVersion: auth.payload.tv ?? 0,
    };
    const current = await validatedD1ScheduleRead((db) =>
              authorizeD1ScheduleActor(db, actor),
            );
    const owner = scheduleReviewOwner(request, auth.payload, {
      ...auth.user,
      role: current.role,
    });
    if (mode === "context")
      return NextResponse.json(
        scheduleRecoveryContext.parse({
          contract: SCHEDULE_RECOVERY,
          enabled:
            current.role === "parent" &&
            current.calendarEnabled &&
            scheduleReviewWritingEnabled() &&
            owner !== null &&
            (await d1ScheduleStorageAvailable()),
          owner,
          userId: actor.userId,
          familyId: actor.familyId,
          role: current.role,
        }),
        { headers },
      );
    if (mode === "inspect") {
      if (!owner || request.headers.get(SCHEDULE_OWNER_HEADER) !== owner.scope)
        throw new ScheduleReviewError("FORBIDDEN");
      const input = scheduleRecoveryInput.parse(
        JSON.parse(await boundedRequestText(request, 65536)),
      );
      return NextResponse.json(
        await reviewD1ScheduleRequest(actor, input.entry, owner.scope),
        { headers },
      );
    }
    if (!scheduleReviewReady()) throw new ScheduleReviewError("UNAVAILABLE");
    if (mode === "read") {
      const params = request.nextUrl.searchParams;
      if (new Set(params.keys()).size !== [...params.keys()].length)
        throw new ScheduleReviewError("INVALID");
      const query = paramsSchema.parse(Object.fromEntries(params));
      const scope = scheduleReviewScope.parse({
        targetId: query.targetId,
        range: { start: query.start, end: query.end },
        timeZone: query.timeZone,
      });
      return NextResponse.json(
        scheduleReadReply.parse(
          await readD1ScheduleSnapshot(actor, scope),
        ),
        { headers },
      );
    }
    if (mode === "preview") {
      const query = scheduleReviewQuery.parse(
        JSON.parse(await boundedRequestText(request, 32768)),
      );
      return NextResponse.json(
        scheduleReadReply.parse(
          await previewD1ScheduleQuery(actor, query),
        ),
        { headers },
      );
    }
    if (
      !scheduleReviewWritingEnabled() ||
      !owner ||
      request.headers.get(SCHEDULE_OWNER_HEADER) !== owner.scope
    )
      throw new ScheduleReviewError("FORBIDDEN");
    const { key, error } = readIdempotencyKey(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    if (!key) {
      const reply = idempotencyError("IDEMPOTENCY_KEY_REQUIRED");
      reply.headers.set("Cache-Control", "private, no-store");
      return reply;
    }
    const command = scheduleMoveCommand.parse(
      JSON.parse(await boundedRequestText(request, 32768)),
    );
    if (
      command.owner.userId !== actor.userId ||
      command.owner.familyId !== actor.familyId
    )
      throw new ScheduleReviewError("FORBIDDEN");
    const result = await writeD1ScheduleMove(actor, command, key);
    return NextResponse.json(result.body, { status: result.status, headers });
  } catch (error) {
    if (error instanceof D1PersonReceiptError) {
      const response = idempotencyError(error.code);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    if (
      error instanceof SyntaxError ||
      error instanceof z.ZodError ||
      error instanceof RequestBodyTooLarge
    )
      return NextResponse.json(
        { error: { code: "SCHEDULE_REVIEW_INVALID_REQUEST" } },
        { status: error instanceof RequestBodyTooLarge ? 413 : 400, headers },
      );
    const result = scheduleFailure(error);
    return NextResponse.json(result.body, { status: result.status, headers });
  }
}
