import { NextRequest } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { refusePairedDevice } from "@/lib/device-refusal";
import { apiError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { isProfileAccountLinkEnabled } from "@/lib/profile-account-link-gate";
export const dynamic = "force-dynamic";
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};
function fail(request: NextRequest, status: number, code: string) {
  return apiError(
    status,
    `PROFILE_LINK_${code}`,
    "This profile link request could not be completed. Refresh and try again.",
    { requestId: getRequestId(request), shape: "nested", headers },
  );
}
async function handle(request: NextRequest, readOnly: boolean) {
  const refusal = await refusePairedDevice(request);
  if (refusal) {
    for (const [name, value] of Object.entries(headers))
      refusal.headers.set(name, value);
    return refusal;
  }
  const [auth, authError] = await authenticateWithFamily(request);
  if (authError) {
    for (const [name, value] of Object.entries(headers))
      authError.headers.set(name, value);
    return authError;
  }
  if (!isProfileAccountLinkEnabled()) return fail(request, 409, "UNSUPPORTED");
  // Profile/account linking still depends on the Prisma credential bridge.
  // Keep the D1 path explicitly unavailable rather than falling through to a
  // null Prisma client and reporting a misleading 500.
  return fail(request, 409, "UNSUPPORTED");
}
export const GET = (request: NextRequest) => handle(request, true);
export const POST = (request: NextRequest) => handle(request, false);
