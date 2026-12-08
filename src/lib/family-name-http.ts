import { renameD1Family, D1FamilySettingsError } from "@/lib/cloudflare/family-settings";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateWithFamily, requireParent } from "@/lib/api-auth";
import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body";
import { updateFamilySchema } from "@/lib/validations";
import { logRouteError } from "@/lib/api-error";
import { getRequestId } from "@/lib/request-id";
const headers = { "Cache-Control": "private, no-store" };
const strictName = z.object({ name_protocol: z.literal(1),
  familyId: z.string().min(1).max(128), name: z.string().trim().min(1).max(100),
  baseName: z.string().max(100),
}).strict();

export async function familyNameHttp(request: NextRequest, strict = false) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) { error.headers.set("Cache-Control", headers["Cache-Control"]); return error; }
    const parent = requireParent(auth.user.role);
    if (parent) { parent.headers.set("Cache-Control", headers["Cache-Control"]); return parent; }
    let body: unknown;
    try { body = await readBoundedJson(request, 8192); }
    catch (error) { return NextResponse.json({ error: "Invalid request" }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400, headers }); }
    const parsed = (strict ? strictName : updateFamilySchema).safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Invalid household name" }, { status: 400, headers });
    const input = parsed.data;
    const command = { familyId: input.familyId, name: input.name, ...(strict ? { baseName: (input as z.infer<typeof strictName>).baseName } : {}) };
    const actor = { userId: auth.user.id, familyId: auth.user.family_id, generation: auth.payload.tv ?? 0 };
    return NextResponse.json(await renameD1Family(command, actor), { headers });
  } catch (error) {
    if (error instanceof D1FamilySettingsError) return NextResponse.json({ error: error.code, code: error.code }, { status: error.status, headers });
    logRouteError("PATCH family name", error, getRequestId(request));
    return NextResponse.json({ error: "Could not update household" }, { status: 500, headers });
  }
}
