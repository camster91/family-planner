// Two-household isolation for /api/capture (#102), on the D1 harness: a
// family's own AI provider settings (and key) are only ever used for that
// family's members.

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { encryptSecret } from "@/lib/secret-box";
import { GET, POST } from "../route";

describe("capture — two households", () => {
  const d1 = useD1();
  const savedKey = process.env.CAPTURE_AI_KEY;
  const realFetch = global.fetch;
  const fetchSpy = jest.fn();

  beforeAll(() => {
    delete process.env.CAPTURE_AI_KEY;
    (global as any).fetch = fetchSpy;
  });
  afterAll(() => {
    global.fetch = realFetch;
    if (savedKey !== undefined) process.env.CAPTURE_AI_KEY = savedKey;
  });
  beforeEach(() => {
    fetchSpy.mockReset();
    // Existing households: a stored blob without the Assistant key keeps it on.
    d1.seed.household({ id: "family-A", features: {}, members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({
      id: "family-B",
      features: {},
      capture_ai_key_enc: encryptSecret(["sk", "family", "b", "secret", "key"].join("-")),
      capture_ai_model: "model-b",
      members: [{ id: "parent-b", role: "parent" }],
    });
  });

  it("returns 401 without a session", async () => {
    const before = snapshotRows(d1);
    expect((await GET(routeRequest("/api/capture"))).status).toBe(401);
    expect((await POST(routeRequest("/api/capture", { body: { text: "dentist tuesday" } }))).status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(snapshotRows(d1)).toEqual(before);
  });
});
