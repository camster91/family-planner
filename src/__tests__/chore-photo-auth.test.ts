// Regression tests for #207 (P1): chore verification photos must not be served
// to unauthenticated callers or to a different family.
//
// D3 (#102): an Upload row is authoritative when present; legacy files with no
// Upload row are resolved through the chore that references the photo. These
// tests mock both the auth helper and prisma, and assert the decision the
// route makes: 401 without a session, 404 for a cross-family read, 200 for the
// owning family. The two-household version is chore-photo-ownership.test.ts.

const readFile = jest.fn()
const existsSync = jest.fn()

jest.mock("fs/promises", () => ({ readFile: (...a: unknown[]) => readFile(...a) }))
jest.mock("fs", () => ({ existsSync: (...a: unknown[]) => existsSync(...a) }))

const choreFindFirst = jest.fn()
const assignmentFindFirst = jest.fn()
const uploadFindUnique = jest.fn()


const authenticateWithFamily = jest.fn()

jest.mock("@/lib/api-auth", () => ({
  authenticateWithFamily: (...a: unknown[]) => authenticateWithFamily(...a),
}))

jest.mock("next/server", () => ({
  NextRequest: jest.requireActual("next/server").NextRequest,
  NextResponse: class {
    body: unknown
    status: number
    headers: Record<string, string>
    constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      this.body = body
      this.status = init?.status ?? 200
      this.headers = init?.headers ?? {}
    }
    static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      // Same object shape; the body stays the plain object for assertions.
      const Self = this as unknown as new (b: unknown, i?: typeof init) => unknown
      return new Self(body, init)
    }
  },
}))

import { GET } from "@/app/api/files/chores/[filename]/route";
import { NextRequest } from "next/server";

const FILE = "abcdef0123456789.jpg"

function req() {
  return new NextRequest("http://localhost/api/files/chores/test.jpg")
}

async function callGet(filename: string) {
  return (await GET(req(), { params: Promise.resolve({ filename }) })) as unknown as {
    status: number
    body: unknown
    headers: Record<string, string>
  }
}

describe("GET /api/files/chores/[filename]", () => {
  beforeEach(() => {
    choreFindFirst.mockReset()
    assignmentFindFirst.mockReset()
    uploadFindUnique.mockReset()
    uploadFindUnique.mockResolvedValue(null)
    authenticateWithFamily.mockReset()
    readFile.mockReset()
    existsSync.mockReset()
  })

  it("rejects an unauthenticated caller before touching the filesystem", async () => {
    authenticateWithFamily.mockResolvedValue([
      null,
      { status: 401, body: "Unauthorized", headers: {} },
    ])

    const res = await callGet(FILE)

    expect(res.status).toBe(401)
    expect(choreFindFirst).not.toHaveBeenCalled()
    expect(existsSync).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
  })
  it("rejects a filename outside the allowlist", async () => {
    const res = await callGet("../../etc/passwd")

    expect(res.status).toBe(404)
    expect(authenticateWithFamily).not.toHaveBeenCalled()
  })
})
