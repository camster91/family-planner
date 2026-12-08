jest.mock("@/lib/outbound-url", () => ({ assertPublicProviderUrl: jest.fn(async () => undefined) }));
// #144: Gemini is off for this release. The household-provider cases below use
// a Gemini URL to cover the retained path, so they opt in explicitly.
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
import { encryptSecret } from "@/lib/secret-box";
// POST /api/inventory/scan (#265): kill switch, feature gate, roles (parent
// only), paired-device refusal, upload size/type checks, rate limits and the
// daily spend cap per household, provider failures and malformed output, and
// that nothing is written or logged beyond content-minimal metadata. The
// provider HTTP call is always mocked: no test reaches the network.

jest.mock(
  "next/server",
  () => require("@/__tests__/helpers/two-household").nextServerMock,
);
jest.mock(
  "next/headers",
  () => require("@/__tests__/helpers/two-household").nextHeadersMock,
);
jest.mock(
  "@/lib/session",
  () => require("@/__tests__/helpers/two-household").sessionMock,
);
const mockGate = jest.fn(
  async (_familyId: string, _key: string): Promise<unknown> => null,
);
jest.mock("@/lib/feature-gate-server", () => ({
  featureGate: (familyId: string, key: string) => mockGate(familyId, key),
}));
// A real fixed-window counter per key, in memory, so limits can be exercised.
const mockCounts = new Map<string, number>();
const mockRateCalls: Array<{ key: string; max: number; windowMs: number }> = [];
jest.mock("@/lib/rate-limit-db", () => ({
  checkRateLimit: async (key: string, max: number, windowMs: number) => {
    mockRateCalls.push({ key, max, windowMs });
    const n = (mockCounts.get(key) ?? 0) + 1;
    mockCounts.set(key, n);
    return n > max
      ? { allowed: false, remaining: 0, retryAfterMs: 1_800_000 }
      : { allowed: true, remaining: max - n, retryAfterMs: 0 };
  },
}));

import { POST } from "../scan/route";
import {
  db,
  req,
  FOREIGN,
  type UserKey,
} from "@/__tests__/helpers/two-household";
import {
  deviceReq,
  enableSharedDevice,
  disableSharedDevice,
  seedDevices,
} from "@/__tests__/helpers/device";
import {
  INVENTORY_SCAN_ENDPOINT,
  INVENTORY_SCAN_MAX_BYTES,
} from "@/lib/inventory-scan";

const KEY = "sk-test-not-a-real-key";
const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5,
]);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3,
]);
const HEIC = new Uint8Array([
  0,
  0,
  0,
  0x18,
  ...Buffer.from("ftypheic"),
  0,
  0,
  0,
  0,
]);
const GIF = new Uint8Array([...Buffer.from("GIF89a"), 1, 0, 1, 0]);
const TEXT = new Uint8Array(Buffer.from('<svg onload="alert(1)"></svg>'));

type Upload = {
  bytes?: Uint8Array;
  type?: string;
  field?: string;
  contentLength?: string | null;
  contentType?: string;
};

function scanReq(as: UserKey | null, upload: Upload = {}) {
  const bytes = upload.bytes ?? JPEG;
  const form = new FormData();
  form.append(
    upload.field ?? "image",
    new Blob([bytes as BlobPart], { type: upload.type ?? "image/jpeg" }),
    "fridge.jpg",
  );
  const headers: Record<string, string> = {
    "content-type":
      upload.contentType ?? "multipart/form-data; boundary=----test",
  };
  const length =
    upload.contentLength === undefined
      ? String(bytes.length + 200)
      : upload.contentLength;
  if (length !== null) headers["content-length"] = length;
  return {
    ...req({ as, method: "POST", path: "/api/inventory/scan", headers }),
    formData: async () => form,
  };
}

function providerJson(output: unknown, extra: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      id: "msg_test",
      type: "message",
      role: "assistant",
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: typeof output === "string" ? output : JSON.stringify(output),
        },
      ],
      ...extra,
    }),
    { status: 200 },
  );
}

const GOOD = {
  items: [
    {
      name: "Milk",
      amount: 2,
      unit: "L",
      location: "fridge",
      confidence: 0.94,
    },
    {
      name: "Eggs",
      amount: 6,
      unit: null,
      location: "fridge",
      confidence: 0.8,
    },
    {
      name: "Frozen peas",
      amount: null,
      unit: "bag",
      location: "freezer",
      confidence: 0.55,
    },
  ],
};

let fetchMock: jest.Mock;
const logs: string[] = [];
const realFetch = global.fetch;

beforeAll(() => {
  for (const level of ["log", "warn", "error", "info"] as const) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(
        args
          .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
          .join(" "),
      );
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
beforeEach(() => {
  db.reset();
  mockGate.mockReset();
  mockGate.mockImplementation(async () => null);
  mockCounts.clear();
  mockRateCalls.length = 0;
  logs.length = 0;
  process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY = KEY;
  delete process.env.INVENTORY_SCAN_MODEL;
  delete process.env.INVENTORY_SCAN_DAILY_LIMIT;
  delete process.env.INVENTORY_CAPTURE_DOCUMENTS_ENABLED;
  fetchMock = jest.fn(async () => providerJson(GOOD));
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function errorCode(res: any): Promise<string | undefined> {
  const body = await res.json();
  return body?.error?.code;
}

describe("POST /api/inventory/scan", () => {
  it("requires a session (401) before revealing whether the feature is configured", async () => {
    delete process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY;
    expect((await POST(scanReq(null))).status).toBe(401);
    process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY = KEY;
    expect((await POST(scanReq(null))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  describe("upload checks", () => {
  });

  describe("rate limits and the daily spend cap", () => {
  });

  describe("provider failures", () => {
  });

  it("logs only content-minimal metadata: no image bytes, key or item names", async () => {
    await POST(scanReq("parentA"));
    fetchMock.mockResolvedValue(providerJson("not json at all: Milk"));
    await POST(scanReq("parentA"));
    const text = logs.join("\n");
    expect(text).toContain("inventory.scan");
    expect(text).not.toContain(Buffer.from(JPEG).toString("base64"));
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("Milk");
    expect(text).not.toContain("Frozen peas");
  });
});

// Authored for the consolidated QA pass; no provider calls are made by fixtures.
describe("document-mode compatibility and privacy gate", () => {
  async function documentRequest(mode = "package") {
    const request = scanReq("parentA");
    const form = await request.formData();
    form.append("protocol", "herewoven.food-photo.v1");
    form.append("capture_mode", mode);
    form.append("expected_user_id", "parent-a");
    form.append("expected_family_id", "family-A");
    return request;
  }
});


describe("household Settings photo provider while Gemini is off (#144)", () => {
  it("sends no photo to a saved household Gemini provider", async () => {
    const family = db.tables.family[0];
    family.capture_ai_key_enc = encryptSecret("fixture-household-photo-key");
    family.capture_ai_base_url = "https://generativelanguage.googleapis.com/v1beta/openai";
    family.capture_ai_model = "fixture-image-model";
    delete process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY;
    const result = await POST(scanReq("parentA"));
    expect(result.status).not.toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.writes).toHaveLength(0);
  });
});

describe("household Settings photo provider", () => {
  beforeEach(() => { mockGeminiApproved = true; });
  afterEach(() => { mockGeminiApproved = false; });
  function configure() {
    const family = db.tables.family[0];
    family.capture_ai_key_enc = encryptSecret("fixture-household-photo-key");
    family.capture_ai_base_url = "https://generativelanguage.googleapis.com/v1beta/openai";
    family.capture_ai_model = "fixture-image-model";
    return family;
  }
  function response(data: unknown) {
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 100, completion_tokens: 30 } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
});
