import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit-db";
import { getClientIp } from "@/lib/client-ip";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { getD1Database } from "@/lib/cloudflare/database";
import { readD1PublicHandoff } from "@/lib/cloudflare/handoffs";

export const dynamic = "force-dynamic";

// GET /api/handoff/share/[token] - Public share view (no auth, no CSRF)
// Returns handoff by share_token if not expired; 404 if not found or expired.
// Only the fields the babysitter page (src/app/handoff/[token]) renders are
// returned — no family_id, created_by, share token or record timestamps. The
// link's own expiry is returned as `link_expires_at` so the sitter can see
// when the link stops working.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    // Unauthenticated endpoint keyed by a bearer token: throttle per IP so
    // tokens cannot be brute-forced.
    const ip = getClientIp(request);
    const rateCheck = await checkRateLimit(
      `handoff-share:${ip}`,
      60,
      15 * 60 * 1000,
    );
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(rateCheck.retryAfterMs / 1000)),
          },
        },
      );
    }

    const { token } = await params;

    const result = await readD1PublicHandoff(token, await getD1Database());
    return NextResponse.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "no-store" },
    });
    // Fail closed: a link with no expiry (legacy rows) is treated as expired.
  } catch (err) {
    logRouteError("GET /api/handoff/share/[token]", err, getRequestId(request));
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
