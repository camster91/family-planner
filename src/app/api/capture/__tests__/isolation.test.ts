// Two-household isolation for /api/capture (#102): a family's own AI provider
// settings (and key) are only ever used for that family's members.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/rate-limit-db", () => require("@/__tests__/helpers/two-household").rateLimitMock);

import { GET, POST } from "../route";
import { encryptSecret } from "@/lib/secret-box";
import { db, req } from "@/__tests__/helpers/two-household";

describe("capture — two households", () => {
  const savedKey = process.env.CAPTURE_AI_KEY;
  const fetchSpy = jest.fn();

  beforeAll(() => {
    delete process.env.CAPTURE_AI_KEY;
    (global as any).fetch = fetchSpy;
  });
  afterAll(() => {
    if (savedKey !== undefined) process.env.CAPTURE_AI_KEY = savedKey;
  });
  beforeEach(() => {
    db.reset();
    fetchSpy.mockReset();
    const b = db.find("family", "family-B")!;
    b.capture_ai_key_enc = encryptSecret("sk-family-b-secret-key");
    b.capture_ai_model = "model-b";
    // Existing households: a stored blob without the Assistant key keeps it on.
    b.features = {};
    db.find("family", "family-A")!.features = {};
  });
  it("returns 401 without a session", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await POST(req({ body: { text: "dentist tuesday" } }))).status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
