// POST /api/messages/attachments on D1 with the private R2 bucket (an
// in-memory stand-in for env.UPLOADS). The draft attachment row and its
// object are kept consistent: when storing fails at either step, neither an
// orphan row nor an orphan object is left behind, and a stored attachment
// belongs to the uploader's household.
import { NextRequest } from "next/server";
import { sessionToken, useD1 } from "@/__tests__/helpers/d1-harness";
import { memoryBucket } from "@/__tests__/helpers/memory-r2";
import { POST as uploadAttachment } from "@/app/api/messages/attachments/route";

const FAM = "attd1-family";
const FAM2 = "attd1-family-2";
const PARENT = "attd1-parent";
const OTHER = "attd1-other";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

function uploadReq(as: string, bytes = PNG) {
  const form = new FormData();
  form.append("file", new File([bytes], "message.png", { type: "image/png" }));
  return new NextRequest(new URL("/api/messages/attachments", "http://localhost"), {
    method: "POST",
    headers: { cookie: `session_token=${sessionToken(as)}` },
    body: form,
  });
}

describe("message attachment upload on D1", () => {
  const bucket = memoryBucket();
  const d1 = useD1({ env: { UPLOADS: bucket } });

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  beforeEach(() => {
    bucket.clear();
    d1.seed.household({ id: FAM, features: { messages: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { messages: true }, members: [{ id: OTHER, role: "parent" }] });
  });

  it("stores the object and one draft row owned by the uploader's household", async () => {
    const response = await uploadAttachment(uploadReq(PARENT));
    expect(response.status).toBe(201);
    const rows = d1.all<{ family_id: string; uploaded_by: string; message_id: string | null; size_bytes: number }>(
      'SELECT family_id, uploaded_by, message_id, size_bytes FROM "MessageAttachment"');
    expect(rows).toEqual([{ family_id: FAM, uploaded_by: PARENT, message_id: null, size_bytes: PNG.byteLength }]);
    expect([...bucket.objects.keys()]).toEqual([expect.stringMatching(new RegExp(`^families/${FAM}/messages/`))]);
  });

  it("leaves no row and no object when placing the object fails", async () => {
    bucket.put.mockRejectedValueOnce(new Error("disk full"));
    const response = await uploadAttachment(uploadReq(PARENT));
    expect(response.status).toBe(500);
    expect(d1.count("MessageAttachment")).toBe(0);
    expect(bucket.objects.size).toBe(0);
  });

  it("removes the published object when the database write fails", async () => {
    d1.sql.exec(`CREATE TRIGGER attd1_fail BEFORE INSERT ON "MessageAttachment" BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    const response = await uploadAttachment(uploadReq(PARENT));
    expect(response.status).toBe(500);
    expect(bucket.put).toHaveBeenCalledTimes(1);
    expect(d1.count("MessageAttachment")).toBe(0);
    expect(bucket.objects.size).toBe(0);
  });
});
