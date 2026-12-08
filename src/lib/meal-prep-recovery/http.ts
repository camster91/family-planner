/** Strict person endpoints; existing legacy bulk routes remain compatible. */
import { type NextRequest } from "next/server";
import { handleD1PrepRecoveryHttp } from "@/lib/cloudflare/meal-recovery";

export async function handlePrepRecoveryHttp(
  request: NextRequest,
  mode: "context" | "inspect" | "apply",
) {
  return handleD1PrepRecoveryHttp(request, mode);
}
