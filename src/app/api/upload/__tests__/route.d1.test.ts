// POST /api/upload on D1 with the private R2 bucket (an in-memory stand-in
// for env.UPLOADS): rate limit, per-household quota, bad bodies, and the
// opportunistic cleanup of stale unreferenced uploads.
//
// The real route, storeD1ChoreUpload and pruneD1UnreferencedUploads run on
// the D1 harness; the rate limit is the real RateLimitEntry counter and the
// quota is the real sum of the household's Upload rows.
import { NextRequest } from "next/server";
import { sessionToken, useD1 } from "@/__tests__/helpers/d1-harness";
import { memoryBucket } from "@/__tests__/helpers/memory-r2";
import { privateObjectGenerationKey } from "@/lib/cloudflare/private-object-keys";
import { POST as upload } from "@/app/api/upload/route";
import {
  FAMILY_UPLOAD_QUOTA_BYTES,
  STALE_UPLOAD_AGE_MS,
  UPLOAD_RATE_LIMIT_MAX,
  UPLOAD_RATE_LIMIT_WINDOW_MS,
} from "@/lib/upload-housekeeping";

const FAM = "upld1-family";
const FAM2 = "upld1-family-2";
const PARENT = "upld1-parent";
const OTHER = "upld1-other";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const OLD = Date.now() - STALE_UPLOAD_AGE_MS - 60_000;
const FRESH = Date.now() - 60_000;

function request(init: { body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", `session_token=${sessionToken(PARENT)}`);
  return new NextRequest(new URL("/api/upload", "http://localhost"), {
    method: "POST", headers, body: init.body, ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as ConstructorParameters<typeof NextRequest>[1]);
}
function uploadReq(bytes: Uint8Array = JPEG) {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], "photo.jpg", { type: "image/jpeg" }));
  return request({ body: form });
}

describe("POST /api/upload on D1", () => {
  const bucket = memoryBucket();
  const d1 = useD1({ env: { UPLOADS: bucket } });
  let seq = 0;

  /** Add an Upload row (and its object) as POST /api/upload would have. */
  function seedUpload(familyId: string, opts: { created_at?: number; size_bytes?: number } = {}) {
    seq += 1;
    const row = {
      id: `upld1-up-${seq}`,
      family_id: familyId,
      filename: `${seq.toString(16).padStart(16, "0")}.jpg`,
      content_type: "image/jpeg",
      size_bytes: opts.size_bytes ?? 100,
      created_at: opts.created_at ?? OLD,
    };
    d1.insert("Upload", row);
    bucket.objects.set(privateObjectGenerationKey(familyId, "chores", row.filename, row.id), { bytes: new Uint8Array([1]), etag: "seed" });
    return row;
  }
  const familyUploads = (familyId: string) => d1.all<{ id: string }>('SELECT id FROM "Upload" WHERE family_id = ? ORDER BY id', familyId).map((r) => r.id);

  beforeAll(() => {
    for (const level of ["error", "warn", "info", "log"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
  });
  beforeEach(() => {
    bucket.clear();
    seq = 0;
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: "parent" }] });
  });

  describe("limits", () => {
    it("rate-limits per user (30 per hour) with a 429 and Retry-After", async () => {
      expect(UPLOAD_RATE_LIMIT_MAX).toBe(30);
      d1.insert("RateLimitEntry", {
        id: "upld1-limit", key: `upload:${PARENT}`, count: UPLOAD_RATE_LIMIT_MAX, windowStart: Date.now(), resetAt: Date.now() + 120_000,
      });
      const res = await upload(uploadReq());
      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("120");
      expect(d1.get('SELECT count FROM "RateLimitEntry" WHERE key = ?', `upload:${PARENT}`)).toEqual({ count: UPLOAD_RATE_LIMIT_MAX + 1 });
      expect(UPLOAD_RATE_LIMIT_WINDOW_MS).toBe(60 * 60 * 1000);
      expect(d1.count("Upload")).toBe(0);
      expect(bucket.put).not.toHaveBeenCalled();
    });

    it("answers 400, not 500, when the body is not form data", async () => {
      const res = await upload(request({ body: JSON.stringify({ file: "x" }), headers: { "content-type": "application/json" } }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/multipart\/form-data/);
      expect(d1.count("Upload")).toBe(0);
    });

    it("refuses a declared body far larger than one photo with 413 before reading it", async () => {
      const big = request({ body: "x", headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(50 * 1024 * 1024) } });
      const res = await upload(big);
      expect(res.status).toBe(413);
      expect(big.bodyUsed).toBe(false);
      expect(d1.count("Upload")).toBe(0);
    });

    it("refuses a chunked body with no Content-Length once it passes the limit (413, nothing parsed)", async () => {
      let pulled = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
      const res = await upload(request({ body, headers: { "content-type": "multipart/form-data; boundary=x" } }));
      expect(res.status).toBe(413);
      expect(pulled).toBeLessThan(10);
      expect(d1.count("Upload")).toBe(0);
    });

    it("stores through the private R2 adapter: one object under the household prefix and one owned Upload row", async () => {
      const res = await upload(uploadReq());
      expect(res.status).toBe(200);
      const rows = d1.all<{ id: string; family_id: string; filename: string; size_bytes: number }>('SELECT id, family_id, filename, size_bytes FROM "Upload"');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ family_id: FAM, size_bytes: JPEG.byteLength });
      expect(bucket.put).toHaveBeenCalledTimes(1);
      expect([...bucket.objects.keys()]).toEqual([privateObjectGenerationKey(FAM, "chores", rows[0].filename, rows[0].id)]);
      expect((await res.json()).filename).toBe(rows[0].filename);
    });

    it("refuses an upload past the household quota with 413 and stores nothing", async () => {
      seedUpload(FAM, { created_at: FRESH, size_bytes: FAMILY_UPLOAD_QUOTA_BYTES });
      const res = await upload(uploadReq());
      expect(res.status).toBe(413);
      expect(familyUploads(FAM)).toEqual(["upld1-up-1"]);
      expect(bucket.objects.size).toBe(1);
    });

    it("counts only the caller's household toward the quota", async () => {
      seedUpload(FAM2, { created_at: FRESH, size_bytes: FAMILY_UPLOAD_QUOTA_BYTES });
      expect((await upload(uploadReq())).status).toBe(200);
      expect(familyUploads(FAM)).toHaveLength(1);
    });

    it("an upload exactly filling the quota is accepted", async () => {
      seedUpload(FAM, { created_at: FRESH, size_bytes: FAMILY_UPLOAD_QUOTA_BYTES - JPEG.length });
      expect((await upload(uploadReq())).status).toBe(200);
      expect(familyUploads(FAM)).toHaveLength(2);
    });

    it("a same-household re-upload of stored bytes is not refused by the quota", async () => {
      const first = await upload(uploadReq());
      expect(first.status).toBe(200);
      seedUpload(FAM, { created_at: FRESH, size_bytes: FAMILY_UPLOAD_QUOTA_BYTES });
      const again = await upload(uploadReq());
      expect(again.status).toBe(200);
      expect((await again.json()).filename).toBe((await first.json()).filename);
      expect(familyUploads(FAM)).toHaveLength(2);
    });
  });

  describe("opportunistic cleanup", () => {
    it("frees space for a household at its quota", async () => {
      const stale = seedUpload(FAM, { size_bytes: FAMILY_UPLOAD_QUOTA_BYTES }); // stale, unreferenced
      const res = await upload(uploadReq());
      expect(res.status).toBe(200);
      expect(d1.count("Upload", "id = ?", stale.id)).toBe(0);
      expect(bucket.objects.has(privateObjectGenerationKey(FAM, "chores", stale.filename, stale.id))).toBe(false);
      expect(familyUploads(FAM)).toHaveLength(1);
    });

    it("keeps a stale upload a chore still references, and other households' uploads", async () => {
      const referenced = seedUpload(FAM);
      const foreign = seedUpload(FAM2);
      d1.insert("Chore", {
        id: "upld1-chore", family_id: FAM, title: "Dishes", assigned_to: PARENT, created_by: PARENT,
        due_date: new Date("2026-10-01T09:00:00Z"), photo_url: `/api/files/chores/${referenced.filename}`,
      });
      expect((await upload(uploadReq())).status).toBe(200);
      expect(d1.count("Upload", "id IN (?, ?)", referenced.id, foreign.id)).toBe(2);
    });

    it("a cleanup failure never fails the upload", async () => {
      const stale = seedUpload(FAM);
      // The cleanup claims a lease before deleting; make that claim fail.
      d1.sql.exec(`CREATE TRIGGER upld1_fail BEFORE INSERT ON "UploadCleanupLease" BEGIN SELECT RAISE(ABORT, 'db down'); END;`);
      const res = await upload(uploadReq());
      expect(res.status).toBe(200);
      expect(d1.count("Upload", "id = ?", stale.id)).toBe(1);
      expect(familyUploads(FAM)).toHaveLength(2);
    });
  });
});
