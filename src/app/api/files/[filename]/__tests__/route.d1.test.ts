// Route-level test for GET /api/files/[filename] (legacy upload root) on D1
// with the private R2 bucket (an in-memory stand-in for env.UPLOADS).
//
// Authentication happens before any storage access, so an unauthenticated
// caller cannot even learn whether a file exists. Household isolation (#102):
// a session alone is not enough — only the family whose chore (or chore
// assignment) references the file is served; everyone else gets the same 404
// as a missing file.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { memoryBucket } from "@/__tests__/helpers/memory-r2";
import { privateObjectKey } from "@/lib/cloudflare/private-object-keys";
import { GET } from "../route";

const FILE_A = "0123456789abcdef.jpg";
const FILE_B = "fedcba9876543210.png";
const FAM = "filesd1-family";
const FAM2 = "filesd1-family-2";
const PARENT = "filesd1-parent";
const OTHER = "filesd1-other";
const BYTES = new TextEncoder().encode("jpeg-bytes");

describe("GET /api/files/[filename] on D1", () => {
  const bucket = memoryBucket();
  const d1 = useD1({ env: { UPLOADS: bucket } });
  const get = (as: string | null, filename: string) => GET(routeRequest(`/api/files/${filename}`, { as }), params({ filename }));

  beforeEach(async () => {
    bucket.clear();
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: "parent" }] });
    const due = new Date("2026-10-01T09:00:00Z");
    d1.insert("Chore", [
      { id: "filesd1-chore-a", family_id: FAM, title: "Dishes", assigned_to: PARENT, created_by: PARENT, due_date: due, photo_url: `/api/files/${FILE_A}` },
      // Bare-name legacy form.
      { id: "filesd1-chore-b", family_id: FAM2, title: "FOREIGN dishes", assigned_to: OTHER, created_by: OTHER, due_date: due, photo_url: FILE_B },
    ]);
    await bucket.put(privateObjectKey(FAM, "chores", FILE_A), BYTES, { httpMetadata: { contentType: "image/jpeg" } });
    await bucket.put(privateObjectKey(FAM2, "chores", FILE_B), BYTES, { httpMetadata: { contentType: "image/png" } });
    bucket.put.mockClear();
    bucket.get.mockClear();
    bucket.head.mockClear();
  });

  it("returns 401 for an unauthenticated caller before any storage access", async () => {
    const res = await get(null, FILE_A);
    expect(res.status).toBe(401);
    expect(bucket.get).not.toHaveBeenCalled();
    expect(bucket.head).not.toHaveBeenCalled();
  });

  it("returns the same 401 whether or not the file exists", async () => {
    bucket.objects.clear();
    const res = await get(null, FILE_A);
    expect(res.status).toBe(401);
    expect(bucket.get).not.toHaveBeenCalled();
  });

  it("rejects a traversal-shaped filename with 404 without auth or storage access", async () => {
    const res = await get(PARENT, "../../etc/passwd");
    expect(res.status).toBe(404);
    expect(bucket.get).not.toHaveBeenCalled();
    expect(bucket.head).not.toHaveBeenCalled();
  });

  it("serves the referencing household's file, privately cached", async () => {
    const res = await get(PARENT, FILE_A);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=300");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES);
    // The bare-name legacy reference serves its own household too.
    expect((await get(OTHER, FILE_B)).status).toBe(200);
  });

  it("another household gets the same 404 as a missing file, without a storage read", async () => {
    expect((await get(OTHER, FILE_A)).status).toBe(404);
    expect((await get(PARENT, FILE_B)).status).toBe(404);
    expect((await get(PARENT, "aaaaaaaaaaaaaaaa.jpg")).status).toBe(404);
    expect(bucket.get).not.toHaveBeenCalled();
  });
});
