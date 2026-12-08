import {
  refuseInventoryReadScope,
  inventoryScopedResponse,
} from "@/lib/inventory-read-http";
import { NextRequest, NextResponse } from "next/server";
import { authenticateWithFamily } from "@/lib/api-auth";
import { featureGate } from "@/lib/feature-gate-server";
import { refusePairedDevice } from "@/lib/device-route";
import { addUTCDays } from "@/lib/dates";
import {
  DEFAULT_USE_SOON_DAYS,
  INVENTORY_DEFAULT_LIMIT,
  INVENTORY_CATEGORIES,
  INVENTORY_LOCATIONS,
  INVENTORY_MAX_LIMIT,
  INVENTORY_SEARCH_MAX,
  InventoryInputError,
  canWriteInventory,
  cleanItemName,
  createInventorySchema,
  parseDays
} from "@/lib/inventory";
import {
  inventoryError,
  inventoryJson,
  readJson,
  todayFrom,
  writeForbidden,
} from "@/lib/inventory-http";
import { readIdempotencyKey } from "@/lib/idempotency";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
import { readD1Inventory, createD1Inventory } from "@/lib/cloudflare/inventory";
import { D1PersonReceiptError } from "@/lib/cloudflare/person-effect";
import { idempotencyError } from "@/lib/idempotency";

export const dynamic = "force-dynamic";

/**
 * GET /api/inventory?location=&category=&q=&expiringWithinDays=&today=&limit=&offset=
 * (#263, #158). The household's ACTIVE items (consumed and discarded ones are
 * left out), by name. `expiringWithinDays=N` keeps items whose date is on or
 * before today + N, passed dates included. `q` matches the name
 * (case-insensitive substring, at most 100 characters); `category` is one of
 * `INVENTORY_CATEGORIES`. Every role may read.
 */
async function handleInventoryRead(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;
    const readScope = { userId: auth.user.id, familyId: auth.user.family_id };
    const scopeRefusal = refuseInventoryReadScope(request, readScope);
    if (scopeRefusal) return scopeRefusal;

    const gate = await featureGate(auth.user.family_id, "inventory");
    if (gate) return gate;

    const { searchParams } = new URL(request.url);
    const today = todayFrom(searchParams);
    if (today instanceof NextResponse) return today;

    const location = searchParams.get("location");
    if (
      location !== null &&
      !(INVENTORY_LOCATIONS as readonly string[]).includes(location)
    ) {
      return inventoryError(
        400,
        "VALIDATION_ERROR",
        `location must be one of ${INVENTORY_LOCATIONS.join(", ")}`,
      );
    }
    const category = searchParams.get("category");
    if (
      category !== null &&
      !(INVENTORY_CATEGORIES as readonly string[]).includes(category)
    ) {
      return inventoryError(
        400,
        "VALIDATION_ERROR",
        `category must be one of ${INVENTORY_CATEGORIES.join(", ")}`,
      );
    }
    const q = (searchParams.get("q") ?? "")
      .normalize("NFC")
      .trim()
      .replace(/\s+/g, " ");
    if (q.length > INVENTORY_SEARCH_MAX) {
      return inventoryError(
        400,
        "VALIDATION_ERROR",
        `q must be at most ${INVENTORY_SEARCH_MAX} characters`,
      );
    }
    const expiringRaw = searchParams.get("expiringWithinDays");
    const expiring =
      expiringRaw === null
        ? null
        : parseDays(expiringRaw, DEFAULT_USE_SOON_DAYS);
    if (expiringRaw !== null && expiring === null) {
      return inventoryError(
        400,
        "VALIDATION_ERROR",
        "expiringWithinDays must be a whole number from 0 to 365",
      );
    }
    const limitRaw = searchParams.get("limit");
    const offsetRaw = searchParams.get("offset");
    const limit =
      limitRaw === null ? INVENTORY_DEFAULT_LIMIT : Number(limitRaw);
    const offset = offsetRaw === null ? 0 : Number(offsetRaw);
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > INVENTORY_MAX_LIMIT ||
      !Number.isInteger(offset) ||
      offset < 0
    ) {
      return inventoryError(
        400,
        "VALIDATION_ERROR",
        `limit must be 1-${INVENTORY_MAX_LIMIT} and offset >= 0`,
      );
    }

    const native = await readD1Inventory(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      {
        today,
        location,
        category,
        query: q || undefined,
        expiresBy:
          expiring === null ? null : addUTCDays(today, expiring),
        limit,
        offset,
      },
    );
    if (native.refusal)
      return NextResponse.json(native.refusal.body, {
        status: native.refusal.status,
        headers: { "Cache-Control": "private, no-store" },
      });
    return inventoryScopedResponse(
      inventoryJson(native.page),
      readScope,
    );
  } catch (err) {
    logRouteError("GET /api/inventory", err, getRequestId(request));
    return inventoryError(500, "INTERNAL_ERROR", "Internal server error");
  }
}

/**
 * POST /api/inventory (#263). Parent or teen; a paired shared device is
 * refused before person auth. Without `ingredient_id` the item is linked to a
 * same-household ingredient with the same normalized name, if one exists.
 *
 * Optional fields (#158): `date_kind` (`best_before` default, or `use_by`),
 * `category`, `purchased_on`, `opened_on`.
 *
 * Optional `Idempotency-Key` (#265, `withIdempotency`): the same key with the
 * same body replays the stored 201 (`Idempotency-Replayed: true`) without a
 * second row; the same key with a different body is 422
 * `IDEMPOTENCY_KEY_REUSED`. Without the header the create simply runs.
 */
export async function POST(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request);
    if (deviceRefusal) return deviceRefusal;

    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    const gate = await featureGate(auth.user.family_id, "inventory");
    if (gate) return gate;

    if (!canWriteInventory(auth.user.role)) return writeForbidden();

    const today = todayFrom(new URL(request.url).searchParams);
    if (today instanceof NextResponse) return today;

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = createInventorySchema.safeParse(json.body);
    if (!parsed.success)
      return inventoryError(
        400,
        "VALIDATION_ERROR",
        parsed.error.issues[0].message,
      );
    const data = parsed.data;
    const familyId = auth.user.family_id;
    const name = cleanItemName(data.name);

    try {
      const result = await createD1Inventory(
        {
          userId: auth.user.id,
          familyId,
          role: auth.user.role,
          generation: auth.payload.tv ?? 0,
        },
        data,
        today,
        key,
      );
      const response = NextResponse.json(result.body, {
        status: result.status,
        headers: result.replayed
          ? { "Idempotency-Replayed": "true" }
          : undefined,
      });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    } catch (error) {
      if (error instanceof D1PersonReceiptError)
        return idempotencyError(error.code);
      if (error instanceof InventoryInputError)
        return inventoryError(400, "INGREDIENT_NOT_FOUND", error.message);
      throw error;
    }
  } catch (err) {
    if (err instanceof InventoryInputError)
      return inventoryError(400, "INGREDIENT_NOT_FOUND", err.message);
    logRouteError("POST /api/inventory", err, getRequestId(request));
    return inventoryError(500, "INTERNAL_ERROR", "Internal server error");
  }
}

export async function GET(request: NextRequest) {
  const response = await handleInventoryRead(request);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
