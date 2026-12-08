import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateWithFamily } from "@/lib/api-auth";
import {
  boundedRequestText,
  RequestBodyTooLarge,
} from "@/lib/bounded-request-text";
import { memberIdentityIdSchema } from "@/lib/member-subject-contract";
import { eventPreparationReady } from "@/lib/event-preparation/owner";
import { chorePreparationContext } from "@/lib/event-preparation/origin-contract";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
export const dynamic = "force-dynamic";
const input = z
  .object({
    ids: z
      .array(memberIdentityIdSchema)
      .min(1)
      .max(150)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
/** POST is a bounded read-only ID batch, never a mutation, receipt or queue. */
export async function POST(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", "private, no-store");
      return error;
    }
    if (!["parent", "child", "teen"].includes(auth.user.role))
      return reply({ error: "Context unavailable" }, 403);
    let parsed: z.infer<typeof input>;
    try {
      parsed = input.parse(
        JSON.parse(await boundedRequestText(request, 65536)),
      );
    } catch (error) {
      return reply(
        { error: "Invalid context request" },
        error instanceof RequestBodyTooLarge ? 413 : 400,
      );
    }
    const owner = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      generation: auth.payload.tv ?? 0,
    };
    const { d1EventPreparationStorageAvailable, readD1OwnPreparationContext } =
      await import("@/lib/cloudflare/chore-read-policy");
    // D1 only advertises this projection when the complete preparation
    // storage guard is present. Table presence alone is not enough: the
    // PostgreSQL contract also requires epoch/identity/lifecycle guards.
    if (
      !eventPreparationReady() ||
      !(await d1EventPreparationStorageAvailable())
    )
      return reply(
        chorePreparationContext.parse({
          owner,
          state: "paused",
          backlinks: {},
          origins: {},
        }),
      );
    if (auth.user.role === "parent") {
      const { readD1ParentPreparationContext } = await import("@/lib/cloudflare/preparation-context");
      const context = await readD1ParentPreparationContext({
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        tokenVersion: auth.payload.tv ?? 0,
        choreIds: parsed.ids,
      });
      return reply(chorePreparationContext.parse({ owner, state: "available", ...context }));
    }
    const ownContext = await readD1OwnPreparationContext({
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      choreIds: parsed.ids,
    });
    return reply(
      chorePreparationContext.parse({
        owner,
        state: "available",
        backlinks: {},
        origins: {},
        ownContext,
      }),
    );
  } catch (error) {
    logRouteError(
      "POST chore preparation context read",
      error,
      getRequestId(request),
    );
    return reply({ error: "Context unavailable" }, 500);
  }
}
