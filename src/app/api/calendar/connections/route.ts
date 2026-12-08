import { NextRequest } from "next/server";
import { readD1CalendarConnections } from "@/lib/cloudflare/calendar-connections";
import { enabledProviders, PROVIDER_LABELS } from "@/lib/calendar-sync/config";
import { authParentForSync, json } from "@/lib/calendar-sync/route-helpers";

export const dynamic = "force-dynamic";

// GET /api/calendar/connections — parents only (#264).
// 404 while calendar sync is not configured (kill switch). Lists the
// providers available to connect and this household's connections. Never
// returns tokens, sync cursors or event content.
export async function GET(request: NextRequest) {
  try {
    const [auth, error] = await authParentForSync(request);
    if (error) return error;
    const nativeConnections = await readD1CalendarConnections({
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload.tv ?? 0,
    });
    return json({
      providers: enabledProviders().map((id) => ({
        id,
        label: PROVIDER_LABELS[id],
      })),
      connections: nativeConnections,
    });
  } catch {
    console.error("Error listing calendar connections");
    return json({ error: "Internal server error" }, 500);
  }
}
