// D3 (#102): chore photo ownership, end to end across two households.
//
// POST /api/upload records an Upload row (family + uploader) for every stored
// file. Chore create / update / complete accept a photo only when it names an
// Upload owned by the caller's family. GET /api/files/chores/[filename] serves
// a file to its Upload family, or — for legacy files with no Upload row — to
// the family whose chore or chore assignment references it.
//
// The real route runs on the D1 harness; the private R2 bucket (env.UPLOADS)
// is an in-memory map. These cases cover the upload's failure recovery
// (D-3: an upload must not straddle a household deletion): the object is put
// in R2 before the ownership batch, and every failure path must leave either
// both the Upload row and its object, or neither.

import { NextRequest } from "next/server";
import { POST as upload } from "@/app/api/upload/route";
import { failStatements, sessionToken, setCloudflareTestEnv, useD1 } from "@/__tests__/helpers/d1-harness";
import type { D1Store } from "@/lib/cloudflare/database";
import { privateObjectKey } from "@/lib/cloudflare/private-object-keys";

const FAMILY_A = "family-A";
const FAMILY_B = "family-B";
const PARENT_A = "parent-a";
// A minimal JPEG: the SOI marker is all sniffImageType needs.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
// Legacy objects (no Upload row) already in each household's namespace.
const LEGACY_A = privateObjectKey(FAMILY_A, "chores", "aaaaaaaaaaaaaaaa.jpg");
const LEGACY_B = privateObjectKey(FAMILY_B, "chores", "bbbbbbbbbbbbbbbb.jpg");

const objects = new Map<string, Uint8Array>();
let failPut = false;
const bucket = {
  async head(key: string) {
    return objects.has(key) ? { key } : null;
  },
  async get(key: string) {
    const bytes = objects.get(key);
    return bytes ? { key, body: new Blob([new Uint8Array(bytes)]).stream(), httpMetadata: {} } : null;
  },
  async put(key: string, bytes: Uint8Array) {
    if (failPut) throw Object.assign(new Error("EIO"), { code: "EIO" });
    objects.set(key, new Uint8Array(bytes));
    return { key };
  },
  async delete(key: string | string[]) {
    for (const k of Array.isArray(key) ? key : [key]) objects.delete(k);
  },
};

function uploadReq(as: string, bytes: Buffer = JPEG) {
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array(bytes)], "photo.jpg", { type: "image/jpeg" }));
  return new NextRequest("http://localhost/api/upload", {
    method: "POST",
    headers: { cookie: `session_token=${sessionToken(as)}` },
    body: fd,
  });
}

describe("D3 chore photo ownership — two households", () => {
  const d1 = useD1({ env: { UPLOADS: bucket } });
  beforeEach(() => {
    d1.seed.household({ id: FAMILY_A, members: [{ id: PARENT_A, role: "parent" }, { id: "child-a", role: "child" }] });
    d1.seed.household({ id: FAMILY_B, members: [{ id: "parent-b", role: "parent" }] });
    objects.clear();
    failPut = false;
    objects.set(LEGACY_A, new Uint8Array(Buffer.from("legacy-a")));
    objects.set(LEGACY_B, new Uint8Array(Buffer.from("legacy-b")));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("stores the object and an Upload row owned by the caller's family", async () => {
    const res = await upload(uploadReq(PARENT_A));
    expect(res.status).toBe(200);
    const { filename } = await res.json();
    expect(d1.all("SELECT family_id, uploaded_by FROM \"Upload\" WHERE filename = ?", filename)).toEqual([
      { family_id: FAMILY_A, uploaded_by: PARENT_A },
    ]);
    const created = [...objects.keys()].filter((k) => k !== LEGACY_A && k !== LEGACY_B);
    expect(created).toHaveLength(1);
    expect(created[0]).toContain(FAMILY_A);
  });

  // D-3: an upload must not straddle a household deletion.
  it("a failed ownership insert removes the object it wrote", async () => {
    const injected = failStatements(d1, /INSERT INTO "Upload"/, { env: { UPLOADS: bucket } });
    const before = new Set(objects.keys());
    const res = await upload(uploadReq(PARENT_A));
    expect(injected.fired()).toBeGreaterThan(0);
    expect(res.status).toBe(500);
    expect([...objects.keys()].filter((k) => !before.has(k))).toEqual([]);
    expect(d1.count("Upload")).toBe(0);
  });

  it("when the ownership batch commits but its response is lost, the row keeps its object", async () => {
    // D1 commits the Upload row in one batch, so the PostgreSQL "commit lost"
    // case becomes: the batch committed, then the call threw. The recovery
    // check sees the committed row and must not delete the object it names.
    const real = d1.db;
    const lossy = (session: D1Store): D1Store =>
      ({
        ...session,
        batch: async (statements: Parameters<D1Store["batch"]>[0]) => {
          const out = await session.batch(statements);
          if (d1.count("Upload") > 0) throw new Error("connection lost during commit");
          return out;
        },
      }) as unknown as D1Store;
    setCloudflareTestEnv({ UPLOADS: bucket, DB: { ...lossy(real), withSession: () => lossy(real.withSession("first-primary") as unknown as D1Store) } });
    const before = new Set(objects.keys());
    expect((await upload(uploadReq(PARENT_A))).status).toBe(500);
    const rows = d1.all<{ id: string; family_id: string }>('SELECT id, family_id FROM "Upload"');
    expect(rows).toHaveLength(1);
    expect(rows[0].family_id).toBe(FAMILY_A);
    const created = [...objects.keys()].filter((k) => !before.has(k));
    expect(created).toHaveLength(1);
    expect(created[0]).toContain(rows[0].id);
  });

  it("leaves no row when putting the object fails", async () => {
    failPut = true;
    const before = new Set(objects.keys());
    expect((await upload(uploadReq(PARENT_A))).status).toBe(500);
    expect([...objects.keys()].filter((k) => !before.has(k))).toEqual([]);
    expect(d1.count("Upload")).toBe(0);
  });
});
