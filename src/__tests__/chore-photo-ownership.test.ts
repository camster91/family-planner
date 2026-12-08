// D3 (#102): chore photo ownership, end to end across two households.
//
// POST /api/upload records an Upload row (family + uploader) for every stored
// file. Chore create / update / complete accept a photo only when it names an
// Upload owned by the caller's family. GET /api/files/chores/[filename] serves
// a file to its Upload family, or — for legacy files with no Upload row — to
// the family whose chore or chore assignment references it.
//
// The real routes run on the two-household fake Prisma client; only the
// filesystem is replaced by an in-memory map.

const mockFiles = new Map<string, Buffer>();

jest.mock("fs/promises", () => ({
  writeFile: async (p: string, buf: Buffer) => {
    mockFiles.set(p, Buffer.from(buf));
  },
  mkdir: async () => undefined,
  rename: async (from: string, to: string) => {
    const buf = mockFiles.get(from);
    if (!buf) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    mockFiles.delete(from);
    mockFiles.set(to, buf);
  },
  unlink: async (p: string) => {
    if (!mockFiles.delete(p)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  },
  readFile: async (p: string) => {
    const buf = mockFiles.get(p);
    if (!buf) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return buf;
  },
}));
// Directories (no extension) always "exist"; files exist once written.
jest.mock("fs", () => ({ existsSync: (p: string) => mockFiles.has(p) || !/\.[a-z]+$/i.test(p) }));

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);
jest.mock("@/lib/gamification-server", () => ({
  awardChoreXP: jest.fn(async () => ({ levelUp: false, newLevel: 1 })),
}));

import path from "path";
import { POST as upload } from "@/app/api/upload/route";
import { GET as serveChorePhoto } from "@/app/api/files/chores/[filename]/route";
import * as chores from "@/app/api/chores/route";
import { POST as createChore } from "@/app/api/chores/create/route";
import { POST as completeChore } from "@/app/api/chores/complete/route";
import { db, req, params, writesTo, type UserKey } from "@/__tests__/helpers/two-household";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/family-planner-uploads";
// A minimal JPEG: the SOI marker is all sniffImageType needs.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
// Legacy files referenced by the seeded chores (no Upload row).
const LEGACY_A = "aaaaaaaaaaaaaaaa.jpg";
const LEGACY_B = "bbbbbbbbbbbbbbbb.jpg";

const newChore = {
  title: "Feed cat",
  points: 10,
  assigned_to: "child-a",
  due_date: "2026-10-01T00:00:00.000Z",
  difficulty: "easy",
  frequency: "once",
};

function uploadReq(as: UserKey, bytes: Buffer = JPEG) {
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array(bytes)], "photo.jpg", { type: "image/jpeg" }));
  return { ...req({ as, method: "POST" }), formData: async () => fd };
}

async function uploadAs(as: UserKey, bytes: Buffer = JPEG): Promise<{ url: string; filename: string }> {
  const res = await upload(uploadReq(as, bytes) as never);
  expect(res.status).toBe(200);
  return (res as any).json();
}

async function view(as: UserKey, filename: string) {
  return (await serveChorePhoto(req({ as }), params({ filename }))) as any;
}

describe("D3 chore photo ownership — two households", () => {
  beforeEach(() => {
    db.reset();
    mockFiles.clear();
    mockFiles.set(path.join(UPLOAD_DIR, "chores", LEGACY_A), Buffer.from("legacy-a"));
    mockFiles.set(path.join(UPLOAD_DIR, "chores", LEGACY_B), Buffer.from("legacy-b"));
  });
  // D-3: an upload must not straddle a household deletion.
  it("a failed ownership insert removes the file it wrote", async () => {
    const { fakePrisma } = require("@/__tests__/helpers/two-household");
    const original = fakePrisma.upload.create;
    fakePrisma.upload.create = async () => {
      throw new Error("db down");
    };
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const before = new Set(mockFiles.keys());
      const res = await upload(uploadReq("parentA") as never);
      expect(res.status).toBe(500);
      expect([...mockFiles.keys()].filter((k) => !before.has(k))).toEqual([]);
    } finally {
      fakePrisma.upload.create = original;
    }
  });
  it("leaves no file when the transaction fails after writing its row (commit lost)", async () => {
    const { fakePrisma } = require("@/__tests__/helpers/two-household");
    const original = fakePrisma.upload.create;
    fakePrisma.upload.create = async (args: unknown) => {
      await original(args);
      throw new Error("connection lost during commit");
    };
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const before = new Set(mockFiles.keys());
      expect((await upload(uploadReq("parentA") as never)).status).toBe(500);
      // The final file is only moved into place after a successful commit.
      expect([...mockFiles.keys()].filter((k) => !before.has(k))).toEqual([]);
    } finally {
      fakePrisma.upload.create = original;
    }
  });
  it("removes its temporary file when moving it into place fails", async () => {
    const fsp = jest.requireMock("fs/promises");
    const original = fsp.rename;
    fsp.rename = async () => {
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const before = new Set(mockFiles.keys());
      expect((await upload(uploadReq("parentA") as never)).status).toBe(500);
      expect([...mockFiles.keys()].filter((k) => !before.has(k))).toEqual([]);
      expect(db.rows("upload")).toHaveLength(0);
    } finally {
      fsp.rename = original;
    }
  });
});
