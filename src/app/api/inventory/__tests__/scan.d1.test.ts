// POST /api/inventory/scan (#265) on D1: a session is required before the
// route reveals whether the feature is configured, logs carry content-minimal
// metadata only, and (#144) a saved household Gemini provider receives no
// photo while Gemini is off. The provider HTTP call is always mocked: no test
// reaches the network. Sessions, the inventory feature gate, the household
// provider settings and the scan rate limits are the real D1 rows.
jest.mock("@/lib/outbound-url", () => ({ assertPublicProviderUrl: jest.fn(async () => undefined) }));
// #144: Gemini is off for this release. The household-provider case covers
// the retained path, so the approval switch is explicit here.
let mockGeminiApproved = false;
jest.mock("@/lib/gemini-policy", () => {
  const actual = jest.requireActual("@/lib/gemini-policy");
  return {
    ...actual,
    geminiProviderApproved: () => mockGeminiApproved,
    geminiBlocked: (value: string | null | undefined) => !mockGeminiApproved && actual.isGeminiProviderUrl(value),
  };
});
jest.mock("@/lib/safe-fetch", () => ({ safeFetch: (...args: Parameters<typeof fetch>) => global.fetch(...args), isUnsafeAddressError: () => false }));

import { NextRequest } from "next/server";
import { sessionToken, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { encryptSecret } from "@/lib/secret-box";
import { POST } from "../scan/route";

const FAM = "scand1-family";
const FAM2 = "scand1-family-2";
const PARENT = "scand1-parent";
const OTHER = "scand1-other";
const KEY = ["sk", "test", "not", "a", "real", "key"].join("-");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);

function scanReq(as: string | null, bytes: Uint8Array = JPEG) {
  const form = new FormData();
  form.append("image", new Blob([bytes as BlobPart], { type: "image/jpeg" }), "fridge.jpg");
  const headers = new Headers();
  if (as) headers.set("cookie", `session_token=${sessionToken(as)}`);
  return new NextRequest(new URL("/api/inventory/scan", "http://localhost"), { method: "POST", headers, body: form });
}

function providerJson(output: unknown) {
  return new Response(JSON.stringify({
    id: "msg_test", type: "message", role: "assistant", stop_reason: "end_turn",
    content: [{ type: "text", text: typeof output === "string" ? output : JSON.stringify(output) }],
  }), { status: 200 });
}

const GOOD = {
  items: [
    { name: "Milk", amount: 2, unit: "L", location: "fridge", confidence: 0.94 },
    { name: "Eggs", amount: 6, unit: null, location: "fridge", confidence: 0.8 },
    { name: "Frozen peas", amount: null, unit: "bag", location: "freezer", confidence: 0.55 },
  ],
};

let fetchMock: jest.Mock;
const logs: string[] = [];
const realFetch = global.fetch;

beforeAll(() => {
  for (const level of ["log", "warn", "error", "info"] as const) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
});
afterAll(() => {
  global.fetch = realFetch;
  delete process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY;
  delete process.env.INVENTORY_SCAN_MODEL;
  delete process.env.INVENTORY_SCAN_DAILY_LIMIT;
  delete process.env.INVENTORY_CAPTURE_DOCUMENTS_ENABLED;
});

describe("POST /api/inventory/scan on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    mockGeminiApproved = false;
    logs.length = 0;
    process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY = KEY;
    delete process.env.INVENTORY_SCAN_MODEL;
    delete process.env.INVENTORY_SCAN_DAILY_LIMIT;
    delete process.env.INVENTORY_CAPTURE_DOCUMENTS_ENABLED;
    fetchMock = jest.fn(async () => providerJson(GOOD));
    global.fetch = fetchMock as unknown as typeof fetch;
    d1.seed.household({ id: FAM, features: { inventory: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { inventory: true }, members: [{ id: OTHER, role: "parent" }] });
  });

  it("requires a session (401) before revealing whether the feature is configured, writing nothing", async () => {
    const before = snapshotRows(d1);
    delete process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY;
    expect((await POST(scanReq(null))).status).toBe(401);
    process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY = KEY;
    expect((await POST(scanReq(null))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("logs only content-minimal metadata: no image bytes, key or item names", async () => {
    expect((await POST(scanReq(PARENT))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValue(providerJson("not json at all: Milk"));
    await POST(scanReq(PARENT));
    // The real D1 rate limiter counted both scans for this member and household only.
    expect(d1.get('SELECT count FROM "RateLimitEntry" WHERE key = ?', `inventory-scan:user:${PARENT}`)).toEqual({ count: 2 });
    expect(d1.count("RateLimitEntry", "key LIKE ?", `%${FAM2}%`)).toBe(0);
    const text = logs.join("\n");
    expect(text).toContain("inventory.scan");
    expect(text).not.toContain(Buffer.from(JPEG).toString("base64"));
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("Milk");
    expect(text).not.toContain("Frozen peas");
  });

  // Authored for the consolidated QA pass; no provider calls are made by fixtures.
  it("household Settings photo provider while Gemini is off (#144): sends no photo to a saved household Gemini provider", async () => {
    d1.run(
      'UPDATE "Family" SET capture_ai_key_enc = ?, capture_ai_base_url = ?, capture_ai_model = ? WHERE id = ?',
      encryptSecret("fixture-household-photo-key"),
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "fixture-image-model",
      FAM,
    );
    delete process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY;
    const before = snapshotRows(d1);
    const result = await POST(scanReq(PARENT));
    expect(result.status).not.toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(snapshotRows(d1)).toEqual(before);
  });
});
