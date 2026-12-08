import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily, requireParent } from "@/lib/api-auth";
import { readD1ImportJobs } from "@/lib/cloudflare/finance-archive";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const [auth, authError] = await authenticateWithFamily(request);
  if (authError) return authError;
  const parentError = requireParent(auth.user.role);
  if (parentError) return parentError;

  const result = await readD1ImportJobs({
    userId: auth.user.id,
    familyId: auth.user.family_id,
    role: auth.user.role,
    generation: auth.payload.tv ?? 0,
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
