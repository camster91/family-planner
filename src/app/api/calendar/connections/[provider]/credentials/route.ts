import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { storageBackend } from "@/lib/storage-backend";
import {
  commitD1CalendarConnection,
  MAX_CALENDAR_CONNECTIONS,
  readD1CalendarConnections,
} from "@/lib/cloudflare/calendar-connections";
import { checkRateLimit } from "@/lib/rate-limit-db";
import { getProviderConfig } from "@/lib/calendar-sync/config";
import { ProviderHttpError } from "@/lib/calendar-sync/http";
import {
  basicAuthorization,
  normaliseAppleId,
  normaliseAppPassword,
  sealICloudCredentials,
} from "@/lib/calendar-sync/icloud-credentials";
import { adapterFor } from "@/lib/calendar-sync/providers";
import {
  authParentForSync,
  json,
  notFound,
} from "@/lib/calendar-sync/route-helpers";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ provider: string }> };

const fail = (status: number, code: string, error: string) =>
  json({ error, code }, status);

// POST /api/calendar/connections/icloud/credentials — parents only.
//
// iCloud has no OAuth: the member types their Apple ID and an app-specific
// password (made at appleid.apple.com). The credentials are checked against
// iCloud CalDAV (principal -> calendar home -> calendars) before anything is
// stored; only then are they sealed (secret-box, bound to household + member)
// and committed under the same household limit and one-per-member rule as the
// OAuth providers. A POST, so the global CSRF header check applies. The body
// is never logged; responses never echo it. 404 while the iCloud flag is off
// or for any other provider (they use start/callback).
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const [auth, error] = await authParentForSync(request);
    if (error) return error;
    const { provider } = await context.params;
    if (provider !== "icloud" || !getProviderConfig("icloud")) return notFound();

    // Each attempt is a sign-in at Apple: keep guessing slow and avoid
    // tripping Apple's own lockout.
    const limit = await checkRateLimit(
      `calsync-icloud:${auth.user.id}`,
      5,
      10 * 60 * 1000,
    );
    if (!limit.allowed) {
      return json(
        {
          error: "Too many connection attempts. Try again later.",
          code: "rate_limited",
        },
        429,
        { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) },
      );
    }

    let body: { apple_id?: unknown; app_password?: unknown };
    try {
      body = await request.json();
    } catch {
      return fail(400, "invalid_body", "Invalid JSON");
    }
    const appleId = normaliseAppleId(body?.apple_id);
    if (!appleId)
      return fail(400, "invalid_apple_id", "Enter the email address of your Apple ID");
    const password = normaliseAppPassword(body?.app_password);
    if (!password)
      return fail(
        400,
        "invalid_app_password",
        "Enter an app-specific password: four groups of four letters, like xxxx-xxxx-xxxx-xxxx",
      );

    const familyId = auth.user.family_id;
    const actor = {
      userId: auth.user.id,
      familyId,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    };
    const backend = storageBackend();
    // Early, friendly refusal; the commit below is what enforces the limit.
    const nativeConnections =
      backend === "d1" ? await readD1CalendarConnections(actor) : null;
    const existing =
      backend === "d1"
        ? nativeConnections?.find((c) => c.provider === "icloud" && c.is_mine)
        : await prisma!.calendarConnection.findFirst({
            where: { family_id: familyId, user_id: auth.user.id, provider: "icloud" },
            select: { id: true },
          });
    if (!existing) {
      const count =
        backend === "d1"
          ? (nativeConnections?.length ?? 0)
          : await prisma!.calendarConnection.count({ where: { family_id: familyId } });
      if (count >= MAX_CALENDAR_CONNECTIONS)
        return fail(
          409,
          "limit",
          `A household can connect at most ${MAX_CALENDAR_CONNECTIONS} calendars`,
        );
    }

    // Verify before storing: a wrong password is never saved.
    try {
      await adapterFor("icloud").listCalendars(
        basicAuthorization({ appleId, password }),
      );
    } catch (err) {
      if (err instanceof ProviderHttpError && err.code === "unauthorized")
        return fail(
          400,
          "icloud_rejected",
          "Apple did not accept that Apple ID and app-specific password",
        );
      console.warn("[calendar-sync] iCloud verification failed", {
        code: err instanceof ProviderHttpError ? err.code : "unknown",
      });
      return fail(502, "icloud_unreachable", "Could not reach iCloud. Try again later.");
    }

    const sealed = sealICloudCredentials({ appleId, password }, familyId, auth.user.id);
    let outcome: string;
    try {
      outcome =
        backend === "d1"
          ? await commitD1CalendarConnection(actor, "icloud", {
              access_token_enc: sealed,
              refresh_token_enc: null,
              token_expires_at: null,
              sync_cursor: null,
              status: "pending",
              last_error: null,
            })
          : await (
              await import("@/lib/calendar-sync/connections")
            ).commitConnection(prisma, {
              familyId,
              userId: auth.user.id,
              provider: "icloud",
              data: {
                access_token_enc: sealed,
                refresh_token_enc: null,
                token_expires_at: null,
                sync_cursor: null,
                status: "pending",
                last_error: null,
              },
              // No refresh token exists for iCloud; the sealed credentials are the grant.
              hasRefreshToken: true,
            });
    } catch {
      outcome = "failed";
    }
    if (outcome === "limit")
      return fail(409, "limit", `A household can connect at most ${MAX_CALENDAR_CONNECTIONS} calendars`);
    if (outcome === "gone")
      return fail(403, "forbidden", "Only parents can connect calendars");
    if (outcome !== "created" && outcome !== "updated")
      return fail(500, "error", "Could not connect the calendar. Try again.");

    if (backend === "d1") {
      const connection = (await readD1CalendarConnections(actor))?.find(
        (c) => c.provider === "icloud" && c.is_mine,
      );
      return json({ connection: connection ?? null }, outcome === "created" ? 201 : 200);
    }
    const { CONNECTION_DTO_SELECT, toConnectionDto } = await import(
      "@/lib/calendar-sync/sync"
    );
    const row = await prisma!.calendarConnection.findFirst({
      where: { family_id: familyId, user_id: auth.user.id, provider: "icloud" },
      select: CONNECTION_DTO_SELECT,
    });
    return json(
      { connection: row ? toConnectionDto(row, auth.user.id) : null },
      outcome === "created" ? 201 : 200,
    );
  } catch {
    console.error("Error connecting iCloud calendar");
    return json({ error: "Internal server error" }, 500);
  }
}
