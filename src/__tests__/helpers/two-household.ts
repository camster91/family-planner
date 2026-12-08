// Shared two-household constants and small module mocks for tests.
//
// This file is NOT a test (jest only collects `*.test.ts`). The fake Prisma
// database that used to live here is gone: route tests run on the in-memory
// D1 harness (`./d1-harness`), which seeds these same household names and ids.
//
// jest.mock factories may only reach module state via require, hence:
//
//   jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);

export const FAMILY_A = 'family-A'
export const FAMILY_B = 'family-B'
export const FOREIGN = 'FOREIGN'

export type UserKey = 'parentA' | 'teenA' | 'childA' | 'parentB' | 'childB' | 'loner'

export const USER_IDS: Record<UserKey, string> = {
  parentA: 'parent-a',
  teenA: 'teen-a',
  childA: 'child-a',
  parentB: 'parent-b',
  childB: 'child-b',
  loner: 'loner',
}

// ---------------------------------------------------------------------------
// next/server.

export type SetCookie = { name: string; value: string; options: Record<string, unknown> }

class MockNextResponse {
  status: number
  headers: Headers
  body: unknown
  /** Every `cookies.set` call, in order, so tests can assert Set-Cookie behaviour. */
  setCookies: SetCookie[] = []
  cookies = {
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      this.setCookies.push({ name, value, options })
    },
    get: () => undefined,
  }
  constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
    this.body = body
    this.status = init?.status ?? 200
    this.headers = new Headers(init?.headers)
  }
  get ok() {
    return this.status >= 200 && this.status < 300
  }
  async json() {
    return typeof this.body === 'string' ? JSON.parse(this.body) : this.body
  }
  async text() {
    return typeof this.body === 'string' ? this.body : JSON.stringify(this.body)
  }
  static json(data: unknown, init?: { status?: number; headers?: Record<string, string> }) {
    return new MockNextResponse(data, init)
  }
  static redirect(url: URL | string, status = 307) {
    return new MockNextResponse(null, { status, headers: { location: String(url) } })
  }
  static next() {
    return new MockNextResponse(null)
  }
}

export const nextServerMock = { NextResponse: MockNextResponse, NextRequest: class {} }

// ---------------------------------------------------------------------------
// Side-effect modules some tests stub.

export const notificationsMock = {
  notificationServiceServer: {
    sendNotification: async () => undefined,
    notifyChoreAssignment: async () => undefined,
  },
}
