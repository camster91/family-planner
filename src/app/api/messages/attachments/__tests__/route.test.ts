const mockFiles = new Map<string, Buffer>();
const mockRefusePairedDevice = jest.fn();
const mockRename = jest.fn();
let afterWriteFile: (() => void | Promise<void>) | undefined;

jest.mock("fs/promises", () => ({
  mkdir: async () => undefined,
  writeFile: async (filePath: string, bytes: Uint8Array) => {
    mockFiles.set(require("node:path").resolve(filePath), Buffer.from(bytes));
    await afterWriteFile?.();
  },
  rename: (...args: [string, string]) => mockRename(...args),
  link: async (from: string, to: string) => {
    const source = require("node:path").resolve(from);
    const target = require("node:path").resolve(to);
    const bytes = mockFiles.get(source);
    if (!bytes) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    if (mockFiles.has(target)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
    mockFiles.set(target, bytes);
  },
  unlink: async (filePath: string) => {
    mockFiles.delete(require("node:path").resolve(filePath));
  },
  readFile: async (filePath: string) => {
    const bytes = mockFiles.get(require("node:path").resolve(filePath));
    if (!bytes) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return bytes;
  },
}));
jest.mock("fs", () => ({
  existsSync: (filePath: string) =>
    mockFiles.has(require("node:path").resolve(filePath)),
}));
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
jest.mock("@/lib/device-route", () => ({
  refusePairedDevice: (...args: unknown[]) => mockRefusePairedDevice(...args),
}));
jest.mock("@/lib/rate-limit-db", () => ({
  checkRateLimit: jest.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
}));
jest.mock("@/lib/feature-gate-server", () => ({
  featureGate: async (familyId: string) => {
    const { db } = require("@/__tests__/helpers/two-household");
    const family = db.find("family", familyId);
    if (family?.features?.messages === false) {
      const { NextResponse } = require("next/server");
      return NextResponse.json(
        { error: "This feature is turned off for your family" },
        { status: 403 },
      );
    }
    return null;
  },
}));

import path from "node:path";
import { GET as serveAttachment } from "@/app/api/messages/attachments/[id]/route";
import { POST as ownedUpload } from "@/app/api/messages/attachments/owned/route";
import { POST as uploadAttachment } from "@/app/api/messages/attachments/route";
import { MESSAGE_ATTACHMENT_MAX_REQUEST_BYTES as MESSAGE_UPLOAD_MAX_REQUEST_BYTES } from "@/lib/message-attachments";
import {
  db,
  fakePrisma,
  FAMILY_A,
  FAMILY_B,
  req,
  params,
} from "@/__tests__/helpers/two-household";

process.env.UPLOAD_DIR = "/tmp/messages-route-test";

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
]);

function uploadReq(
  as: "parentA" | "parentB" | "childA" = "parentA",
  bytes = PNG,
  headers: Record<string, string> = {},
) {
  const formData = new FormData();
  formData.append(
    "file",
    new File([bytes], "message.png", { type: "image/png" }),
  );
  return {
    ...req({
      as,
      method: "POST",
      headers: {
        "content-length": String(bytes.byteLength + 1024),
        ...headers,
      },
    }),
    formData: async () => formData,
  };
}

describe("message attachment routes", () => {
  beforeEach(() => {
    db.reset();
    db.find("family", FAMILY_A)!.features = { messages: true };
    db.find("family", FAMILY_B)!.features = { messages: true };
    mockFiles.clear();
    afterWriteFile = undefined;
    mockRefusePairedDevice.mockReset();
    mockRefusePairedDevice.mockResolvedValue(null);
    mockRename.mockReset();
    mockRename.mockImplementation(async (from: string, to: string) => {
      const bytes = mockFiles.get(require("node:path").resolve(from));
      if (!bytes) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      mockFiles.delete(require("node:path").resolve(from));
      mockFiles.set(require("node:path").resolve(to), bytes);
    });
    db.tables.messageAttachment = [];
  });
  it("removes the database row and temporary file when final placement fails", async () => {
    mockRename.mockRejectedValueOnce(new Error("disk full"));

    const response = await uploadAttachment(uploadReq() as never);

    expect(response.status).toBe(500);
    expect(db.rows("messageAttachment")).toHaveLength(0);
    expect(mockFiles.size).toBe(0);
  });
});
