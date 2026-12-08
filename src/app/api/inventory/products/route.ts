import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { refusePairedDevice } from "@/lib/device-route";
import { foodGtin } from "@/lib/food-product-contract";
import { normalizeFoodBarcode } from "@/lib/food-barcode";
import {
  foodProductLookupConfig,
  lookupPublicFoodProduct,
} from "@/lib/food-product-provider";
import { readD1FoodProduct } from "@/lib/cloudflare/inventory";
import { checkD1RateLimit } from "@/lib/cloudflare/rate-limit";
import { getD1Database } from "@/lib/cloudflare/database";
const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number, code: string) =>
  NextResponse.json({ error: { code } }, { status, headers });
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try {
    const device = await refusePairedDevice(request);
    if (device) {
      device.headers.set("Cache-Control", headers["Cache-Control"]);
      return device;
    }
    const [auth, error] = await authenticateWithFamily(request);
    if (error) {
      error.headers.set("Cache-Control", headers["Cache-Control"]);
      return error;
    }
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      tokenVersion: auth.payload.tv ?? 0,
    };
    const params = new URL(request.url).searchParams;
    if (
      [...params.keys()].some((key) => !["barcode", "lookup"].includes(key)) ||
      params.getAll("barcode").length !== 1 ||
      params.getAll("lookup").length > 1 ||
      (params.has("lookup") && params.get("lookup") !== "1")
    )
      return fail(400, "INVALID_REQUEST");
    const code = foodGtin.safeParse(params.get("barcode"));
    if (!code.success) return fail(400, "INVALID_BARCODE");
    const config = foodProductLookupConfig();
    const nativeActor = {
      userId: actor.userId,
      familyId: actor.familyId,
      role: auth.user.role,
      generation: actor.tokenVersion,
    };
    const scoped = await readD1FoodProduct(nativeActor, code.data);
    if (scoped.refusal)
      return NextResponse.json(scoped.refusal.body, {
        status: scoped.refusal.status,
        headers,
      });
    let product: unknown = scoped.product ?? null;
    if (params.get("lookup") === "1") {
      if (!config) return fail(503, "PRODUCT_LOOKUP_DISABLED");
      if (normalizeFoodBarcode(code.data, "gtin_14")?.restricted)
        return fail(422, "LOCAL_OR_VARIABLE_CODE");
      const reserved = await checkD1RateLimit(
        await getD1Database(),
        "food-product-public-read-v1",
        1,
        5100,
        Date.now(),
      );
      if (!reserved.allowed) return fail(429, "PRODUCT_LOOKUP_WAIT");
      product = await lookupPublicFoodProduct(code.data, config);
      const current = await readD1FoodProduct(nativeActor, code.data);
      if (current.refusal)
        return NextResponse.json(current.refusal.body, {
          status: current.refusal.status,
          headers,
        });
    }
    return NextResponse.json(
      {
        context: { userId: actor.userId, familyId: actor.familyId },
        barcode: code.data,
        product,
        publicLookupAvailable: !!config,
      },
      { headers },
    );
  } catch {
    return fail(503, "PRODUCT_LOOKUP_UNAVAILABLE");
  }
}
